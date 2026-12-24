#import "sim.h"
#import <dlfcn.h>
#import <libproc.h>

static const int kMaxElements = 500;
static const int kMaxDepth = 80;
static const int kMaxProbes = 600;
static const CGFloat kStep = 32;
// Bigger than one control, so its inside may hold what the walk cannot see.
static const CGFloat kContainer = 250;
static const CGFloat kTopBand = 60, kBottomBand = 110;

@implementation SimTree {
    NSObject *_device;
    NSObject *_translator;
    dispatch_queue_t _replies;
    int _left;
    NSHashTable *_visited;
    NSMutableSet<NSString *> *_frames;
    NSMutableArray<NSValue *> *_leaves, *_wide;
}

- (instancetype)initWithDevice:(NSObject *)device {
    self = [super init];
    _device = device;
    _replies = dispatch_queue_create("carbon.simulator.accessibility", DISPATCH_QUEUE_SERIAL);
    return self;
}

- (BOOL)load:(NSError **)error {
    if (_translator) return YES;
    dlopen("/System/Library/PrivateFrameworks/AccessibilityPlatformTranslation.framework/AccessibilityPlatformTranslation", RTLD_NOW);
    NSObject *translator = SimCall(NSClassFromString(@"AXPTranslator"), @"sharedInstance");
    if (!translator || ![_device respondsToSelector:NSSelectorFromString(@"sendAccessibilityRequestAsync:completionQueue:completionHandler:")]) {
        if (error) *error = SimError(@"This Mac cannot read what is on the simulator's screen.");
        return NO;
    }
    [translator setValue:self forKey:@"bridgeTokenDelegate"];
    [translator setValue:@YES forKey:@"supportsDelegateTokens"];
    [translator setValue:@YES forKey:@"accessibilityEnabled"];
    _translator = translator;
    return YES;
}

// One device a process, so one token answers for every request.
static NSString *const kToken = @"carbon";

- (NSObject *)frontmostTranslation:(NSError **)error {
    if (![self load:error]) return nil;
    SEL ask = NSSelectorFromString(@"frontmostApplicationWithDisplayId:bridgeDelegateToken:");
    NSObject *found = ((id (*)(id, SEL, uint32_t, id))objc_msgSend)(_translator, ask, 0, kToken);
    [found setValue:kToken forKey:@"bridgeDelegateToken"];
    if (!found && error) *error = SimError(@"The simulator is not showing an app yet.");
    return found;
}

- (NSObject *)elementFrom:(NSObject *)translation {
    [translation setValue:kToken forKey:@"bridgeDelegateToken"];
    SEL convert = NSSelectorFromString(@"macPlatformElementFromTranslation:");
    NSObject *element = ((id (*)(id, SEL, id))objc_msgSend)(_translator, convert, translation);
    [self stamp:element];
    return element;
}

- (void)stamp:(NSObject *)element {
    [[element valueForKey:@"translation"] setValue:kToken forKey:@"bridgeDelegateToken"];
}

static CGRect Frame(NSObject *element) {
    NSValue *frame = [element valueForKey:@"accessibilityFrame"];
    return [frame isKindOfClass:NSValue.class] ? NSRectToCGRect(frame.rectValue) : CGRectZero;
}

static NSString *FrameKey(CGRect r) {
    return [NSString stringWithFormat:@"%ld,%ld,%ld,%ld", lround(r.origin.x), lround(r.origin.y), lround(r.size.width), lround(r.size.height)];
}

static NSString *Text(NSObject *element, NSString *key) {
    id value = [element valueForKey:key];
    if ([value isKindOfClass:NSAttributedString.class]) value = [value string];
    if ([value isKindOfClass:NSNumber.class]) value = [value stringValue];
    return [value isKindOfClass:NSString.class] && [value length] ? value : nil;
}

- (NSMutableDictionary *)fields:(NSObject *)element frame:(CGRect)frame {
    NSString *role = Text(element, @"accessibilityRole") ?: @"";
    if ([role hasPrefix:@"AX"]) role = [role substringFromIndex:2];
    NSMutableDictionary *out = [NSMutableDictionary dictionaryWithDictionary:@{
        @"role": role,
        @"frame": @[@(frame.origin.x), @(frame.origin.y), @(frame.size.width), @(frame.size.height)],
    }];
    out[@"label"] = Text(element, @"accessibilityLabel");
    out[@"value"] = Text(element, @"accessibilityValue");
    out[@"id"] = Text(element, @"accessibilityIdentifier");
    out[@"kind"] = Text(element, @"accessibilityRoleDescription");
    NSNumber *enabled = [element valueForKey:@"accessibilityEnabled"];
    if ([enabled isKindOfClass:NSNumber.class] && !enabled.boolValue) out[@"disabled"] = @YES;
    return out;
}

- (NSMutableDictionary *)read:(NSObject *)element depth:(int)depth {
    if (_left <= 0 || depth > kMaxDepth || [_visited containsObject:element]) return nil;
    [_visited addObject:element];
    _left--;
    [self stamp:element];
    CGRect frame = Frame(element);
    NSMutableDictionary *out = [self fields:element frame:frame];
    NSMutableArray *children = [NSMutableArray array];
    for (NSObject *child in [element valueForKey:@"accessibilityChildren"]) {
        NSDictionary *read = [self read:child depth:depth + 1];
        if (read) [children addObject:read];
    }
    [_frames addObject:FrameKey(frame)];
    if (children.count) out[@"children"] = children;
    else if (MAX(frame.size.width, frame.size.height) < kContainer) [_leaves addObject:[NSValue valueWithRect:NSRectFromCGRect(frame)]];
    else if (MIN(frame.size.width, frame.size.height) < kContainer && ![self isGroup:out[@"role"]]) [_wide addObject:[NSValue valueWithRect:NSRectFromCGRect(frame)]];
    return out;
}

- (BOOL)isGroup:(NSString *)role {
    static NSSet *groups;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        groups = [NSSet setWithArray:@[@"", @"Application", @"Window", @"Group", @"ScrollArea", @"Table", @"Collection", @"Outline", @"List", @"WebArea", @"LayoutArea", @"SplitGroup", @"TabGroup", @"Toolbar", @"GenericElement", @"Unknown"]];
    });
    return [groups containsObject:role];
}

static BOOL Covers(NSArray<NSValue *> *rects, CGPoint point) {
    for (NSValue *rect in rects) if (CGRectContainsPoint(NSRectToCGRect(rect.rectValue), point)) return YES;
    return NO;
}

- (NSObject *)hit:(CGPoint)point {
    SEL ask = NSSelectorFromString(@"objectAtPoint:displayId:bridgeDelegateToken:");
    return ((id (*)(id, SEL, CGPoint, uint32_t, id))objc_msgSend)(_translator, ask, point, 0, kToken);
}

/// Hit-tests a grid for what the walk misses: a bar, a keyboard or a web page
/// drawn by another process is no one's child.
- (NSArray *)probe:(CGRect)bounds {
    NSMutableArray *found = [NSMutableArray array];
    NSMutableSet *seen = [NSMutableSet set];
    int probes = kMaxProbes;
    for (CGFloat y = CGRectGetMinY(bounds) + kStep / 2; y < CGRectGetMaxY(bounds); y += kStep) {
        BOOL band = y < CGRectGetMinY(bounds) + kTopBand || y >= CGRectGetMaxY(bounds) - kBottomBand;
        for (CGFloat x = CGRectGetMinX(bounds) + kStep / 2; x < CGRectGetMaxX(bounds); x += kStep) {
            CGPoint point = CGPointMake(x, y);
            if (Covers(_leaves, point) || (!band && Covers(_wide, point))) continue;
            if (_left <= 0 || probes-- <= 0) return found;
            NSObject *translation = [self hit:point];
            if (!translation || [seen containsObject:translation]) continue;
            [seen addObject:translation];
            NSObject *element = [self elementFrom:translation];
            if (!element) continue;
            CGRect frame = Frame(element);
            if ([_frames containsObject:FrameKey(frame)]) continue;
            if (fabs(frame.size.width - bounds.size.width) < 1 && fabs(frame.size.height - bounds.size.height) < 1) continue;
            NSDictionary *read = [self read:element depth:0];
            if (read) [found addObject:read];
        }
    }
    return found;
}

- (NSDictionary *)describe:(NSError **)error {
    NSObject *translation = [self frontmostTranslation:error];
    if (!translation) return nil;
    NSObject *root = [self elementFrom:translation];
    if (!root) { if (error) *error = SimError(@"The simulator is not showing an app yet."); return nil; }
    _left = kMaxElements;
    _visited = [NSHashTable hashTableWithOptions:NSPointerFunctionsObjectPointerPersonality];
    _frames = [NSMutableSet set];
    _leaves = [NSMutableArray array];
    _wide = [NSMutableArray array];
    NSMutableDictionary *tree = [self read:root depth:0];
    CGRect bounds = Frame(root);
    if (bounds.size.width > 1 && bounds.size.height > 1) {
        NSArray *more = [self probe:bounds];
        if (more.count) tree[@"children"] = [tree[@"children"] ?: @[] arrayByAddingObjectsFromArray:more];
    }
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    out[@"root"] = tree;
    out[@"app"] = [self bundle:translation];
    out[@"size"] = @[@(bounds.size.width), @(bounds.size.height)];
    if (_left <= 0) out[@"truncated"] = @YES;
    return out;
}

- (NSDictionary *)elementAt:(CGPoint)point error:(NSError **)error {
    NSObject *app = [self frontmostTranslation:error];
    if (!app) return nil;
    CGRect bounds = Frame([self elementFrom:app]);
    NSObject *translation = [self hit:CGPointMake(point.x * bounds.size.width, point.y * bounds.size.height)];
    NSObject *element = translation ? [self elementFrom:translation] : nil;
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    out[@"size"] = @[@(bounds.size.width), @(bounds.size.height)];
    out[@"app"] = [self bundle:app];
    if (element) out[@"element"] = [self fields:element frame:Frame(element)];
    return out;
}

- (NSString *)frontmost {
    NSObject *translation = [self frontmostTranslation:nil];
    return translation ? [self bundle:translation] : nil;
}

/// A simulated app is a process on this Mac, so its bundle is on disk.
- (NSString *)bundle:(NSObject *)translation {
    if (![translation respondsToSelector:NSSelectorFromString(@"pid")]) return nil;
    char path[PROC_PIDPATHINFO_MAXSIZE];
    if (proc_pidpath([[translation valueForKey:@"pid"] intValue], path, sizeof path) <= 0) return nil;
    NSString *at = @(path);
    while (at.length > 1) {
        at = at.stringByDeletingLastPathComponent;
        if ([at.pathExtension isEqualToString:@"app"])
            return [NSDictionary dictionaryWithContentsOfFile:[at stringByAppendingPathComponent:@"Info.plist"]][@"CFBundleIdentifier"];
    }
    return nil;
}

// AXPTranslator's `bridgeTokenDelegate`: how its requests reach the device.

- (id)accessibilityTranslationDelegateBridgeCallbackWithToken:(NSString *)token {
    return ^id(id request) { return [self ask:request]; };
}

- (id)ask:(id)request {
    __block id answer;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    SEL send = NSSelectorFromString(@"sendAccessibilityRequestAsync:completionQueue:completionHandler:");
    ((void (*)(id, SEL, id, id, id))objc_msgSend)(_device, send, request, _replies, ^(id response) {
        answer = response;
        dispatch_semaphore_signal(done);
    });
    if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC))) answer = nil;
    return answer ?: SimCall(NSClassFromString(@"AXPTranslatorResponse"), @"emptyResponse");
}

- (CGRect)accessibilityTranslationConvertPlatformFrameToSystem:(CGRect)rect withToken:(NSString *)token { return rect; }
- (id)accessibilityTranslationRootParentWithToken:(NSString *)token { return nil; }

@end
