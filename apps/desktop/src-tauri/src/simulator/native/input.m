#import "sim.h"
#import <dlfcn.h>
#import <mach/mach.h>

typedef void *(*MouseMessage)(const CGPoint *, const CGPoint *_Nullable, uint32_t, int32_t, CGFloat, CGFloat, uint32_t);
typedef void *(*ButtonMessage)(int32_t, int32_t, int32_t);
typedef void *(*KeyMessage)(uint32_t, uint32_t);
typedef void *(*UsageMessage)(uint32_t, uint32_t, uint32_t, uint32_t);

static const uint32_t kTouchTarget = 0x32;
static const int32_t kButtonTarget = 0x33;
enum { kHome = 0x0, kLock = 0x1, kSoftwareKeyboard = 0x3f0, kSiri = 0x400002 };
static const uint32_t kBottomEdge = 3;
// A finger this close to an edge starts a system gesture instead of a scroll.
static const double kScrollMargin = 0.08;

@implementation SimInput {
    NSObject *_device;
    NSObject *_client;
    dispatch_queue_t _queue;
    MouseMessage _mouse;
    ButtonMessage _button;
    KeyMessage _key;
    UsageMessage _usage;
    BOOL _scrolling;
    CGPoint _anchor, _finger;
    uint64_t _scroll;
}

- (instancetype)initWithDevice:(NSObject *)device error:(NSError **)error {
    self = [super init];
    _device = device;
    _queue = dispatch_queue_create("carbon.simulator.input",
        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    _mouse = dlsym(RTLD_DEFAULT, "IndigoHIDMessageForMouseNSEvent");
    _button = dlsym(RTLD_DEFAULT, "IndigoHIDMessageForButton");
    _key = dlsym(RTLD_DEFAULT, "IndigoHIDMessageForKeyboardArbitrary");
    _usage = dlsym(RTLD_DEFAULT, "IndigoHIDMessageForHIDArbitrary");
    Class client = NSClassFromString(@"_TtC12SimulatorKit24SimDeviceLegacyHIDClient");
    SEL init = NSSelectorFromString(@"initWithDevice:error:");
    if (!_mouse || !client || ![client instancesRespondToSelector:init]) {
        if (error) *error = SimError(@"This version of Xcode does not let Carbon touch the simulator.");
        return nil;
    }
    NSError *failure;
    // `init` returns a retained object; the cast has to say so or ARC leaks it.
    typedef id (*Init)(id __attribute__((ns_consumed)), SEL, id, NSError **) __attribute__((ns_returns_retained));
    _client = ((Init)objc_msgSend)([client alloc], init, device, &failure);
    if (!_client) {
        if (error) *error = failure ?: SimError(@"Could not connect to the simulator's input.");
        return nil;
    }
    return self;
}

- (BOOL)send:(void *)message {
    SEL send = NSSelectorFromString(@"sendWithMessage:freeWhenDone:completionQueue:completion:");
    if (!message) return NO;
    if (![_client respondsToSelector:send]) { free(message); return NO; }
    ((void (*)(id, SEL, void *, BOOL, id, id))objc_msgSend)(_client, send, message, YES, _queue, ^(NSError *error) {
        if (error) fprintf(stderr, "input: %s\n", error.localizedDescription.UTF8String);
    });
    return YES;
}

- (BOOL)rawTouch:(BOOL)down at:(CGPoint)point and:(const CGPoint *)second edge:(uint32_t)edge {
    return [self send:_mouse(&point, second, kTouchTarget, down ? 1 : 2, 1, 1, edge)];
}

- (BOOL)touch:(NSString *)phase x:(double)x y:(double)y edge:(uint32_t)edge {
    [self endScroll];
    return [self rawTouch:![phase isEqualToString:@"up"] at:CGPointMake(x, y) and:NULL edge:edge];
}

- (BOOL)touch:(NSString *)phase x:(double)x y:(double)y x2:(double)x2 y2:(double)y2 {
    [self endScroll];
    CGPoint second = CGPointMake(x2, y2);
    return [self rawTouch:![phase isEqualToString:@"up"] at:CGPointMake(x, y) and:&second edge:0];
}

static double Inside(double v) { return MIN(MAX(v, kScrollMargin), 1 - kScrollMargin); }

/// No wheel event reaches iOS, so a wheel is a finger dragging under the pointer.
- (void)scrollX:(double)dx y:(double)dy atX:(double)x y:(double)y {
    if (!_scrolling) {
        _anchor = _finger = CGPointMake(Inside(x), Inside(y));
        [self rawTouch:YES at:_finger and:NULL edge:0];
        usleep(8000);
        _scrolling = YES;
    }
    CGPoint next = CGPointMake(_finger.x - dx, _finger.y - dy);
    if (next.x != Inside(next.x) || next.y != Inside(next.y)) {
        [self rawTouch:NO at:_finger and:NULL edge:0];
        _finger = _anchor;
        [self rawTouch:YES at:_finger and:NULL edge:0];
        usleep(8000);
        next = CGPointMake(_finger.x - dx, _finger.y - dy);
    }
    _finger = CGPointMake(Inside(next.x), Inside(next.y));
    [self rawTouch:YES at:_finger and:NULL edge:0];
    uint64_t scroll = ++_scroll;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
        if (self->_scroll == scroll) [self endScroll];
    });
}

- (void)endScroll {
    if (!_scrolling) return;
    _scrolling = NO;
    [self rawTouch:NO at:_finger and:NULL edge:0];
}

- (BOOL)dragFrom:(CGPoint)from to:(CGPoint)to duration:(double)duration hold:(double)hold edge:(uint32_t)edge {
    [self endScroll];
    if (![self rawTouch:YES at:from and:NULL edge:edge]) return NO;
    usleep((useconds_t)(MAX(hold, 0.016) * 1e6));
    int steps = MAX(1, (int)(duration / 0.016));
    BOOL still = CGPointEqualToPoint(from, to);
    for (int i = 1; !still && i <= steps; i++) {
        double t = (double)i / steps;
        [self rawTouch:YES at:CGPointMake(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t) and:NULL edge:edge];
        usleep(16000);
    }
    return [self rawTouch:NO at:to and:NULL edge:edge];
}

- (BOOL)key:(uint32_t)usage down:(BOOL)down {
    return _key && [self send:_key(usage, down ? 1 : 2)];
}

- (BOOL)hardware:(int32_t)source hold:(double)hold {
    if (!_button || ![self send:_button(source, 1, kButtonTarget)]) return NO;
    usleep((useconds_t)(hold * 1e6));
    return [self send:_button(source, 2, kButtonTarget)];
}

- (BOOL)consumer:(uint32_t)usage {
    if (!_usage || ![self send:_usage(kTouchTarget, 0x0C, usage, 1)]) return NO;
    usleep(50000);
    return [self send:_usage(kTouchTarget, 0x0C, usage, 2)];
}

- (BOOL)press:(NSString *)button frontmost:(NSString *)frontmost {
    if ([button isEqualToString:@"home"]) return [self home:frontmost];
    if ([button isEqualToString:@"app-switcher"]) {
        if (![self hardware:kHome hold:0]) return NO;
        usleep(150000);
        return [self hardware:kHome hold:0];
    }
    if ([button isEqualToString:@"lock"]) return [self hardware:kLock hold:0.05];
    if ([button isEqualToString:@"siri"]) return [self hardware:kSiri hold:0.3];
    if ([button isEqualToString:@"keyboard"]) return [self hardware:kSoftwareKeyboard hold:0.05];
    if ([button isEqualToString:@"volume-up"]) return [self consumer:0xE9];
    if ([button isEqualToString:@"volume-down"]) return [self consumer:0xEA];
    return NO;
}

/// Xcode 26 and later drop the home button's own message, so leaving an app is
/// opening the home screen, and a home screen page is left by its own gesture.
- (BOOL)home:(NSString *)frontmost {
    if ([frontmost isEqualToString:@"com.apple.springboard"])
        return [self dragFrom:CGPointMake(0.5, 0.95) to:CGPointMake(0.5, 0.70) duration:0.16 hold:0.016 edge:kBottomEdge];
    SEL launch = NSSelectorFromString(@"launchApplicationWithID:options:pid:error:");
    if (![_device respondsToSelector:launch]) return [self hardware:kHome hold:0];
    pid_t pid = 0;
    NSError *error;
    BOOL ok = ((BOOL (*)(id, SEL, id, id, pid_t *, NSError **))objc_msgSend)(_device, launch, @"com.apple.springboard", @{}, &pid, &error);
    if (!ok) fprintf(stderr, "home: %s\n", error.localizedDescription.UTF8String);
    return ok;
}

/// GraphicsServices' orientation event, sent to SpringBoard's own port.
- (BOOL)rotate:(uint32_t)orientation {
    SEL lookup = NSSelectorFromString(@"lookup:error:");
    if (orientation < 1 || orientation > 4 || ![_device respondsToSelector:lookup]) return NO;
    NSError *error;
    mach_port_t port = ((mach_port_t (*)(id, SEL, id, NSError **))objc_msgSend)(_device, lookup, @"PurpleWorkspacePort", &error);
    if (!port) return NO;
    union { mach_msg_header_t header; uint8_t bytes[112]; } message = {0};
    message.header.msgh_bits = MACH_MSGH_BITS(MACH_MSG_TYPE_COPY_SEND, 0);
    message.header.msgh_size = 108;
    message.header.msgh_remote_port = port;
    message.header.msgh_id = 0x7B;
    uint32_t kind = 50 | 0x20000, length = 4;
    memcpy(message.bytes + 0x18, &kind, 4);
    memcpy(message.bytes + 0x48, &length, 4);
    memcpy(message.bytes + 0x4C, &orientation, 4);
    return mach_msg(&message.header, MACH_SEND_MSG | MACH_SEND_TIMEOUT, 108, 0, MACH_PORT_NULL, 1000, MACH_PORT_NULL) == KERN_SUCCESS;
}

- (BOOL)setHardwareKeyboard:(BOOL)connected {
    SEL set = NSSelectorFromString(@"setHardwareKeyboardEnabled:keyboardType:error:");
    if (![_device respondsToSelector:set]) return NO;
    BOOL (*call)(id, SEL, BOOL, uint8_t, NSError **) = (void *)objc_msgSend;
    NSError *error;
    if (connected) {
        // iOS only notices a keyboard arriving, so one already there leaves first.
        if (!call(_device, set, NO, 0, &error)) return NO;
        usleep(250000);
    }
    return call(_device, set, connected, 0, &error);
}

@end
