// The simulator engine: one process per simulator, spawned by Carbon as
// `carbon --simulator-engine <udid>`. Requests arrive as JSON lines on stdin and
// answers leave as tagged frames on stdout (sim.h). A process of its own because
// all of this rides private frameworks, and a crash in one must not take the
// server and its sessions down.
#import "sim.h"
#import <dlfcn.h>
#import <stdatomic.h>

static int gOut = -1;
static dispatch_queue_t gWriter;
static atomic_int gVideo;

static void WriteAll(const void *bytes, size_t length) {
    const char *at = bytes;
    while (length) {
        ssize_t wrote = write(gOut, at, length);
        if (wrote < 0 && errno == EINTR) continue;
        if (wrote <= 0) _exit(0); // Carbon is gone.
        at += wrote;
        length -= (size_t)wrote;
    }
}

BOOL SimVideoHasRoom(void) { return atomic_load(&gVideo) < 8; }

void SimWrite(SimTag tag, NSData *payload) {
    BOOL video = tag <= SimTagJPEG;
    if (video) atomic_fetch_add(&gVideo, 1);
    dispatch_async(gWriter, ^{
        uint32_t length = CFSwapInt32HostToBig((uint32_t)payload.length + 1);
        uint8_t head[5];
        memcpy(head, &length, 4);
        head[4] = tag;
        WriteAll(head, 5);
        WriteAll(payload.bytes, payload.length);
        if (video) atomic_fetch_sub(&gVideo, 1);
    });
}

static NSData *JSON(NSDictionary *object) {
    return [NSJSONSerialization dataWithJSONObject:object options:0 error:nil] ?: [NSData data];
}

void SimEvent(NSDictionary *event) { SimWrite(SimTagEvent, JSON(event)); }

NSError *SimError(NSString *message) {
    return [NSError errorWithDomain:@"CarbonSimulator" code:1 userInfo:@{NSLocalizedDescriptionKey: message}];
}

id SimCall(id target, NSString *name) {
    SEL selector = NSSelectorFromString(name);
    return [target respondsToSelector:selector] ? ((id (*)(id, SEL))objc_msgSend)(target, selector) : nil;
}

static NSString *DeveloperDir(void) {
    // Passed by Carbon, which has already asked `xcode-select`.
    return NSProcessInfo.processInfo.environment[@"DEVELOPER_DIR"] ?: @"/Applications/Xcode.app/Contents/Developer";
}

void SimLoadFrameworks(void) {
    NSString *dev = DeveloperDir();
    for (NSString *path in @[
        @"/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
        [dev stringByAppendingString:@"/Library/PrivateFrameworks/CoreSimulator.framework/CoreSimulator"],
        // Xcode 27 moved it; 26 and older keep it with the private ones.
        [dev stringByAppendingString:@"/../SharedFrameworks/SimulatorKit.framework/SimulatorKit"],
        [dev stringByAppendingString:@"/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit"],
    ]) dlopen(path.fileSystemRepresentation, RTLD_NOW | RTLD_GLOBAL);
}

NSObject *SimFindDevice(NSString *udid, NSError **error) {
    Class contexts = NSClassFromString(@"SimServiceContext");
    SEL shared = NSSelectorFromString(@"sharedServiceContextForDeveloperDir:error:");
    if (![contexts respondsToSelector:shared]) {
        if (error) *error = SimError(@"Xcode's simulator could not be loaded.");
        return nil;
    }
    id context = ((id (*)(id, SEL, id, NSError **))objc_msgSend)(contexts, shared, DeveloperDir(), error);
    NSString *custom = NSProcessInfo.processInfo.environment[@"CARBON_SIMULATOR_SET"];
    id set = custom.length
        ? ((id (*)(id, SEL, id, NSError **))objc_msgSend)(context, NSSelectorFromString(@"deviceSetWithPath:error:"), custom, error)
        : ((id (*)(id, SEL, NSError **))objc_msgSend)(context, NSSelectorFromString(@"defaultDeviceSetWithError:"), error);
    for (NSObject *device in [set valueForKey:@"devices"])
        if ([[[device valueForKey:@"UDID"] UUIDString] isEqualToString:udid.uppercaseString]) return device;
    if (error && !*error) *error = SimError(@"That simulator no longer exists.");
    return nil;
}

@interface SimEngine : NSObject
@end

@implementation SimEngine {
    NSObject *_device;
    SimScreen *_screen;
    SimInput *_input;
    SimTree *_tree;
    dispatch_queue_t _treeQueue;
}

- (BOOL)open:(NSString *)udid error:(NSError **)error {
    SimLoadFrameworks();
    _device = SimFindDevice(udid, error);
    if (!_device) return NO;
    if (![[_device valueForKey:@"stateString"] isEqual:@"Booted"]) { *error = SimError(@"That simulator is not running."); return NO; }
    _screen = [[SimScreen alloc] initWithDevice:_device];
    if (![_screen start:error]) return NO;
    // A failure here leaves the screen worth watching.
    NSError *input;
    _input = [[SimInput alloc] initWithDevice:_device error:&input];
    if (input) SimEvent(@{@"type": @"warning", @"message": input.localizedDescription});
    _tree = [[SimTree alloc] initWithDevice:_device];
    _treeQueue = dispatch_queue_create("carbon.simulator.tree", DISPATCH_QUEUE_SERIAL);
    [self watchState];
    return YES;
}

/// Everything held here dies with the boot, so the process ends and Carbon
/// starts another.
- (void)watchState {
    SEL watch = NSSelectorFromString(@"registerNotificationHandlerOnQueue:handler:");
    if (![_device respondsToSelector:watch]) return;
    ((unsigned long (*)(id, SEL, id, id))objc_msgSend)(_device, watch, dispatch_get_main_queue(), ^(NSDictionary *info) {
        if (![info[@"notification"] isEqual:@"device_state"]) return;
        if ([info[@"new_state"] intValue] == 3) return;
        SimEvent(@{@"type": @"stopped"});
        dispatch_sync(gWriter, ^{});
        _exit(0);
    });
}

static double Num(NSDictionary *from, NSString *key, double fallback) {
    id value = from[key];
    return [value isKindOfClass:NSNumber.class] && isfinite([value doubleValue]) ? [value doubleValue] : fallback;
}

static void Reply(NSNumber *request, NSDictionary *result, NSError *error) {
    if (!request) return;
    NSMutableDictionary *out = [NSMutableDictionary dictionaryWithDictionary:@{@"id": request, @"ok": error ? @NO : @YES}];
    if (result) out[@"result"] = result;
    if (error) out[@"error"] = error.localizedDescription;
    SimWrite(SimTagReply, JSON(out));
}

/// Runs on the main queue. What reads the tree goes to its own, since a screen
/// that is slow to answer must not hold back the reader's finger.
- (void)handle:(NSDictionary *)ask {
    NSNumber *request = [ask[@"id"] isKindOfClass:NSNumber.class] ? ask[@"id"] : nil;
    NSString *op = [ask[@"op"] isKindOfClass:NSString.class] ? ask[@"op"] : @"";
    double x = Num(ask, @"x", 0.5), y = Num(ask, @"y", 0.5);

    if ([op isEqualToString:@"tree"] || [op isEqualToString:@"at"]) {
        dispatch_async(_treeQueue, ^{ @autoreleasepool {
            NSError *error;
            NSDictionary *found = [op isEqualToString:@"tree"] ? [self->_tree describe:&error] : [self->_tree elementAt:CGPointMake(x, y) error:&error];
            Reply(request, found, found ? nil : error ?: SimError(@"The simulator did not answer."));
        }});
        return;
    }
    if ([op isEqualToString:@"stream"]) {
        [_screen streamH264:[ask[@"h264"] boolValue] jpeg:[ask[@"jpeg"] boolValue] maxSide:(int)Num(ask, @"maxSide", 0) bitrate:(int)Num(ask, @"bitrate", 0)];
        return Reply(request, nil, nil);
    }
    if ([op isEqualToString:@"keyframe"]) return [_screen requestKeyframe];
    if ([op isEqualToString:@"image"]) {
        NSData *image = [_screen imageOfType:ask[@"type"] ?: @"png" maxSide:(int)Num(ask, @"maxSide", 0) turn:(int)Num(ask, @"turn", 1)];
        if (!image || !request) return Reply(request, nil, SimError(@"The simulator's screen could not be read."));
        uint32_t number = CFSwapInt32HostToBig(request.unsignedIntValue);
        NSMutableData *out = [NSMutableData dataWithBytes:&number length:4];
        [out appendData:image];
        return SimWrite(SimTagImage, out);
    }

    if (!_input) return Reply(request, nil, SimError(@"This version of Xcode does not let Carbon touch the simulator."));
    BOOL ok = NO;
    if ([op isEqualToString:@"touch"]) {
        NSString *phase = ask[@"phase"] ?: @"down";
        ok = ask[@"x2"]
            ? [_input touch:phase x:x y:y x2:Num(ask, @"x2", 0.5) y2:Num(ask, @"y2", 0.5)]
            : [_input touch:phase x:x y:y edge:(uint32_t)Num(ask, @"edge", 0)];
    } else if ([op isEqualToString:@"scroll"]) {
        [_input scrollX:Num(ask, @"dx", 0) y:Num(ask, @"dy", 0) atX:x y:y];
        ok = YES;
    } else if ([op isEqualToString:@"drag"]) {
        ok = [_input dragFrom:CGPointMake(x, y) to:CGPointMake(Num(ask, @"toX", x), Num(ask, @"toY", y))
                     duration:MIN(Num(ask, @"duration", 0.3), 10) hold:MIN(Num(ask, @"hold", 0), 10) edge:(uint32_t)Num(ask, @"edge", 0)];
    } else if ([op isEqualToString:@"key"]) {
        ok = [_input key:(uint32_t)Num(ask, @"usage", 0) down:[ask[@"down"] boolValue]];
    } else if ([op isEqualToString:@"type"]) {
        // Each stroke is `[usage]`, or `[usage, modifier]` held around it.
        ok = YES;
        for (NSArray *stroke in ask[@"strokes"]) {
            uint32_t usage = [stroke[0] unsignedIntValue], modifier = stroke.count > 1 ? [stroke[1] unsignedIntValue] : 0;
            if (modifier) [_input key:modifier down:YES];
            ok = [_input key:usage down:YES] && ok;
            usleep(6000);
            [_input key:usage down:NO];
            if (modifier) [_input key:modifier down:NO];
            usleep(6000);
        }
    } else if ([op isEqualToString:@"button"]) {
        NSString *button = ask[@"name"] ?: @"";
        if ([button isEqualToString:@"home"]) {
            dispatch_async(_treeQueue, ^{
                NSString *front = [self->_tree frontmost];
                dispatch_async(dispatch_get_main_queue(), ^{
                    BOOL pressed = [self->_input press:button frontmost:front];
                    Reply(request, nil, pressed ? nil : SimError(@"The simulator did not take that."));
                });
            });
            return;
        }
        ok = [_input press:button frontmost:nil];
    } else if ([op isEqualToString:@"rotate"]) {
        ok = [_input rotate:(uint32_t)Num(ask, @"orientation", 1)];
    } else if ([op isEqualToString:@"keyboard"]) {
        ok = [_input setHardwareKeyboard:[ask[@"connected"] boolValue]];
    } else {
        return Reply(request, nil, SimError([NSString stringWithFormat:@"unknown request `%@`", op]));
    }
    Reply(request, nil, ok ? nil : SimError(@"The simulator did not take that."));
}

@end

/// Runs until stdin closes or the simulator stops. Never returns.
void carbon_simulator_engine(const char *udid) {
    @autoreleasepool {
        signal(SIGPIPE, SIG_IGN);
        // Apple's frameworks print to stdout, which carries the frames here.
        gOut = dup(STDOUT_FILENO);
        dup2(STDERR_FILENO, STDOUT_FILENO);
        gWriter = dispatch_queue_create("carbon.simulator.writer",
            dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
        SimEngine *engine = [SimEngine new];
        NSError *error;
        if (![engine open:@(udid) error:&error]) {
            SimEvent(@{@"type": @"failed", @"message": error.localizedDescription ?: @"The simulator could not be opened."});
            dispatch_sync(gWriter, ^{});
            _exit(1);
        }
        SimEvent(@{@"type": @"ready"});
        [NSThread detachNewThreadWithBlock:^{
            char *line = NULL;
            size_t room = 0;
            ssize_t length;
            while ((length = getline(&line, &room, stdin)) > 0) {
                @autoreleasepool {
                    NSData *bytes = [NSData dataWithBytes:line length:(NSUInteger)length];
                    NSDictionary *ask = [NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil];
                    if ([ask isKindOfClass:NSDictionary.class]) dispatch_async(dispatch_get_main_queue(), ^{ [engine handle:ask]; });
                }
            }
            _exit(0);
        }];
    }
    dispatch_main();
}
