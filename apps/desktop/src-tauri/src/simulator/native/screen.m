#import "sim.h"
#import <IOSurface/IOSurface.h>
#import <ImageIO/ImageIO.h>
#import <VideoToolbox/VideoToolbox.h>

// The frame callback can fire before the surface's seed reflects the new
// frame, so an unmoved seed is looked at again on this schedule.
static const int kRecheckMs[] = {1, 1, 2, 4, 8, 16};
static const int kRechecks = sizeof(kRecheckMs) / sizeof(kRecheckMs[0]);
static const int kMaxInFlight = 3;
static const double kJPEGInterval = 1.0 / 20;

@protocol SimFramebuffer
- (void)registerScreenCallbacksWithUUID:(NSUUID *)uuid
                          callbackQueue:(dispatch_queue_t)queue
                          frameCallback:(void (^)(void))frame
                surfacesChangedCallback:(void (^)(void))surfaces
              propertiesChangedCallback:(void (^)(void))properties;
- (void)unregisterScreenCallbacksWithUUID:(NSUUID *)uuid;
@end

static double Now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1e9; }

@implementation SimScreen {
    NSObject *_device;
    NSObject *_io;
    dispatch_queue_t _queue;
    dispatch_source_t _timer;
    NSArray<NSObject *> *_descriptors;
    NSArray<NSUUID *> *_uuids;
    CGSize _native;

    // Reading `framebufferSurface` is an XPC round trip, so it is kept a second.
    IOSurfaceRef _surface;
    double _surfaceAt;
    uint32_t _lastID, _lastSeed;
    BOOL _seen;
    uint64_t _callback;
    int _ticks;

    BOOL _h264, _jpeg, _needsKey, _described, _pending;
    int _maxSide, _bitrate, _inFlight, _reportedW, _reportedH;
    double _jpegAt;
    BOOL _jpegPending;
    int64_t _frame;
    VTCompressionSessionRef _encoder;
    VTPixelTransferSessionRef _transfer;
    CVPixelBufferPoolRef _pool;
    int _width, _height;
}

- (instancetype)initWithDevice:(NSObject *)device {
    self = [super init];
    _device = device;
    _queue = dispatch_queue_create("carbon.simulator.screen",
        dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0));
    _maxSide = 4096;
    return self;
}

- (BOOL)start:(NSError **)error {
    __block NSError *failure;
    dispatch_sync(_queue, ^{
        NSObject *type = SimCall(self->_device, @"deviceType");
        SEL size = NSSelectorFromString(@"mainScreenSize");
        if ([type respondsToSelector:size]) self->_native = ((CGSize (*)(id, SEL))[type methodForSelector:size])(type, size);
        self->_io = SimCall(self->_device, @"io");
        if (!self->_io) { failure = SimError(@"The simulator has no screen to read."); return; }
        [self wire];
    });
    if (failure) { if (error) *error = failure; return NO; }
    _timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _queue);
    dispatch_source_set_timer(_timer, DISPATCH_TIME_NOW, 200 * NSEC_PER_MSEC, 20 * NSEC_PER_MSEC);
    __weak SimScreen *weak = self;
    dispatch_source_set_event_handler(_timer, ^{ [weak tick]; });
    dispatch_resume(_timer);
    return YES;
}

- (void)tick {
    [self capture:NO];
    // A screen can appear after boot on ports that did not exist when first asked.
    if (!_seen && ++_ticks % 5 == 0) [self wire];
}

- (void)wire {
    for (NSUInteger i = 0; i < _descriptors.count; i++) {
        id<SimFramebuffer> old = (id)_descriptors[i];
        if ([(NSObject *)old respondsToSelector:@selector(unregisterScreenCallbacksWithUUID:)])
            [old unregisterScreenCallbacksWithUUID:_uuids[i]];
    }
    SimCall(_io, @"updateIOPorts");
    NSMutableArray *found = [NSMutableArray array], *uuids = [NSMutableArray array];
    for (NSObject *port in [_io valueForKey:@"deviceIOPorts"]) {
        NSString *kind = [SimCall(port, @"portIdentifier") description];
        if (![kind isEqualToString:@"com.apple.framebuffer.display"]) continue;
        NSObject *descriptor = SimCall(port, @"descriptor");
        if (![descriptor respondsToSelector:NSSelectorFromString(@"framebufferSurface")]) continue;
        if (![descriptor respondsToSelector:@selector(registerScreenCallbacksWithUUID:callbackQueue:frameCallback:surfacesChangedCallback:propertiesChangedCallback:)]) continue;
        [found addObject:descriptor];
        [uuids addObject:[NSUUID UUID]];
    }
    _descriptors = found;
    _uuids = uuids;
    [self forgetSurface];
    __weak SimScreen *weak = self;
    for (NSUInteger i = 0; i < found.count; i++) {
        [(id<SimFramebuffer>)found[i] registerScreenCallbacksWithUUID:uuids[i]
            callbackQueue:_queue
            frameCallback:^{ [weak changed]; }
            surfacesChangedCallback:^{ [weak surfacesChanged]; }
            propertiesChangedCallback:^{}];
    }
}

- (void)forgetSurface {
    if (_surface) CFRelease(_surface);
    _surface = NULL;
}

- (void)surfacesChanged {
    [self forgetSurface];
    [self changed];
}

- (void)changed {
    uint64_t callback = ++_callback;
    if (![self capture:NO]) [self recheck:callback attempt:0];
}

- (void)recheck:(uint64_t)callback attempt:(int)attempt {
    if (attempt >= kRechecks) return;
    __weak SimScreen *weak = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, kRecheckMs[attempt] * NSEC_PER_MSEC), _queue, ^{
        SimScreen *me = weak;
        if (!me || me->_callback != callback) return;
        if (![me capture:NO]) [me recheck:callback attempt:attempt + 1];
    });
}

/// The device's own screen: the smallest surface of the native size, else the
/// largest live one, since an external display adds ports of its own.
- (IOSurfaceRef)surface {
    if (_surface && Now() - _surfaceAt < 1) return _surface;
    IOSurfaceRef exact = NULL, largest = NULL;
    size_t exactArea = 0, largestArea = 0;
    for (NSObject *descriptor in _descriptors) {
        IOSurfaceRef candidate = (__bridge IOSurfaceRef)SimCall(descriptor, @"framebufferSurface");
        if (!candidate) continue;
        size_t w = IOSurfaceGetWidth(candidate), h = IOSurfaceGetHeight(candidate), area = w * h;
        if (!area) continue;
        size_t nw = (size_t)llround(_native.width), nh = (size_t)llround(_native.height);
        BOOL native = (w == nw && h == nh) || (w == nh && h == nw);
        if (native && (!exact || area < exactArea)) { exact = candidate; exactArea = area; }
        if (area > largestArea) { largest = candidate; largestArea = area; }
    }
    IOSurfaceRef best = exact ?: largest;
    if (best) CFRetain(best);
    [self forgetSurface];
    _surface = best;
    _surfaceAt = Now();
    return _surface;
}

/// Sends the screen if it moved. False when a frame was announced and the
/// surface has not changed yet.
- (BOOL)capture:(BOOL)force {
    IOSurfaceRef surface = [self surface];
    if (!surface) return YES;
    uint32_t identity = IOSurfaceGetID(surface), seed = IOSurfaceGetSeed(surface);
    if (_seen && !force && !_pending && identity == _lastID && seed == _lastSeed) return NO;
    _lastID = identity;
    _lastSeed = seed;
    _seen = YES;
    int w = (int)IOSurfaceGetWidth(surface), h = (int)IOSurfaceGetHeight(surface);
    if (w != _reportedW || h != _reportedH) {
        _reportedW = w;
        _reportedH = h;
        SimEvent(@{@"type": @"screen", @"width": @(w), @"height": @(h)});
    }
    if (!_h264 && !_jpeg) return YES;
    // Catching up: the newest frame goes out once one of these lands.
    if (_inFlight >= kMaxInFlight) { _pending = YES; return YES; }
    _pending = NO;
    if (_jpeg) [self sendJPEG:surface];
    if (_h264) [self encode:surface];
    return YES;
}

- (void)sendJPEG:(IOSurfaceRef)surface {
    double wait = _jpegAt + kJPEGInterval - Now();
    if (wait > 0 || !SimVideoHasRoom()) {
        if (_jpegPending) return;
        _jpegPending = YES;
        __weak SimScreen *weak = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(MAX(wait, 0.02) * NSEC_PER_SEC)), _queue, ^{
            SimScreen *me = weak;
            if (!me) return;
            me->_jpegPending = NO;
            if (me->_jpeg && [me surface]) [me sendJPEG:[me surface]];
        });
        return;
    }
    _jpegAt = Now();
    NSData *image = [self image:surface type:@"jpeg" maxSide:MIN(_maxSide, 1400) turn:1];
    if (image) SimWrite(SimTagJPEG, image);
}

- (CVPixelBufferRef)wrap:(IOSurfaceRef)surface CF_RETURNS_RETAINED {
    CVPixelBufferRef buffer = NULL;
    CVPixelBufferCreateWithIOSurface(NULL, surface,
        (__bridge CFDictionaryRef)@{(id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA)}, &buffer);
    return buffer;
}

- (void)encode:(IOSurfaceRef)surface {
    size_t sw = IOSurfaceGetWidth(surface), sh = IOSurfaceGetHeight(surface);
    double scale = MIN(1, (double)_maxSide / MAX(sw, sh));
    int w = (int)llround(sw * scale / 2) * 2, h = (int)llround(sh * scale / 2) * 2;
    if (!_encoder || w != _width || h != _height) [self rebuild:w height:h];
    if (!_encoder || !_pool) return;
    if (!_needsKey && !SimVideoHasRoom()) _needsKey = YES;
    if (_needsKey && !SimVideoHasRoom()) {
        _pending = YES;
        return;
    }

    // The simulator draws into its surfaces again as soon as it can, so the
    // encoder works from a copy. This scales it in the same pass.
    CVPixelBufferRef source = [self wrap:surface], copy = NULL;
    if (!source) return;
    if (CVPixelBufferPoolCreatePixelBuffer(NULL, _pool, &copy) != kCVReturnSuccess) { CFRelease(source); return; }
    OSStatus moved = VTPixelTransferSessionTransferImage(_transfer, source, copy);
    CFRelease(source);
    if (moved != noErr) { CFRelease(copy); return; }

    BOOL key = _needsKey;
    _needsKey = NO;
    _inFlight++;
    NSDictionary *props = key ? @{(id)kVTEncodeFrameOptionKey_ForceKeyFrame: @YES} : nil;
    __weak SimScreen *weak = self;
    VTCompressionSessionRef session = _encoder;
    OSStatus status = VTCompressionSessionEncodeFrameWithOutputHandler(session, copy,
        CMTimeMake(++_frame, 60), kCMTimeInvalid, (__bridge CFDictionaryRef)props, NULL,
        ^(OSStatus result, VTEncodeInfoFlags __unused flags, CMSampleBufferRef sample) {
            if (sample) CFRetain(sample);
            dispatch_async(self->_queue, ^{
                SimScreen *me = weak;
                if (me) [me encoded:result == noErr ? sample : NULL wasKey:key session:session];
                if (sample) CFRelease(sample);
            });
        });
    CFRelease(copy);
    if (status != noErr) { _inFlight--; _needsKey |= key; }
}

- (void)encoded:(CMSampleBufferRef)sample wasKey:(BOOL)key session:(VTCompressionSessionRef)session {
    _inFlight--;
    if (session != _encoder) return;
    if (!sample) _needsKey |= key;
    else [self send:sample];
    if (_pending) [self capture:YES];
}

- (void)send:(CMSampleBufferRef)sample {
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    if (!block) return;
    size_t length = CMBlockBufferGetDataLength(block);
    NSMutableData *bytes = [NSMutableData dataWithLength:length];
    if (CMBlockBufferCopyDataBytes(block, 0, length, bytes.mutableBytes) != noErr) return;
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sample, false);
    BOOL key = YES;
    if (attachments && CFArrayGetCount(attachments))
        key = !CFDictionaryContainsKey(CFArrayGetValueAtIndex(attachments, 0), kCMSampleAttachmentKey_NotSync);
    if (key) {
        // Sent with every keyframe, so a reader joining late needs nothing else.
        NSData *record = [self parameterSets:CMSampleBufferGetFormatDescription(sample)];
        if (record) { SimWrite(SimTagDescription, record); _described = YES; }
    }
    if (_described) SimWrite(key ? SimTagKey : SimTagDelta, bytes);
}

/// The avcC record (ISO/IEC 14496-15 §5.2.4.1) WebCodecs takes as `description`.
- (NSData *)parameterSets:(CMFormatDescriptionRef)format {
    const uint8_t *sps, *pps;
    size_t spsLength, ppsLength;
    if (!format
        || CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 0, &sps, &spsLength, NULL, NULL) != noErr
        || CMVideoFormatDescriptionGetH264ParameterSetAtIndex(format, 1, &pps, &ppsLength, NULL, NULL) != noErr
        || spsLength < 4) return nil;
    NSMutableData *out = [NSMutableData data];
    uint8_t head[] = {1, sps[1], sps[2], sps[3], 0xFF, 0xE1, spsLength >> 8, spsLength & 0xFF};
    [out appendBytes:head length:sizeof head];
    [out appendBytes:sps length:spsLength];
    uint8_t middle[] = {1, ppsLength >> 8, ppsLength & 0xFF};
    [out appendBytes:middle length:sizeof middle];
    [out appendBytes:pps length:ppsLength];
    return out;
}

- (void)rebuild:(int)w height:(int)h {
    if (_encoder) { VTCompressionSessionInvalidate(_encoder); CFRelease(_encoder); _encoder = NULL; }
    if (_pool) { CVPixelBufferPoolRelease(_pool); _pool = NULL; }
    if (!_transfer) VTPixelTransferSessionCreate(NULL, &_transfer);
    _width = w;
    _height = h;
    _described = NO;
    _needsKey = YES;
    CVPixelBufferPoolCreate(NULL, NULL, (__bridge CFDictionaryRef)@{
        (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
        (id)kCVPixelBufferWidthKey: @(w),
        (id)kCVPixelBufferHeightKey: @(h),
        (id)kCVPixelBufferIOSurfacePropertiesKey: @{},
    }, &_pool);

    // Without low-latency rate control the decoder holds back a queue of
    // frames, some 300ms, though the stream reorders nothing.
    OSStatus status = -1;
    if (@available(macOS 11.3, *)) {
        NSDictionary *spec = @{(id)kVTVideoEncoderSpecification_EnableLowLatencyRateControl: @YES};
        status = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, (__bridge CFDictionaryRef)spec, NULL, NULL, NULL, NULL, &_encoder);
    }
    if (status != noErr) status = VTCompressionSessionCreate(NULL, w, h, kCMVideoCodecType_H264, NULL, NULL, NULL, NULL, NULL, &_encoder);
    if (status != noErr) {
        _encoder = NULL;
        SimEvent(@{@"type": @"warning", @"message": [NSString stringWithFormat:@"No video encoder (%d).", (int)status]});
        return;
    }
    // 0.1 bits a pixel: at a fixed rate a full-screen animation starves the
    // encoder, which then drops frames and queues the rest.
    double target = MIN(MAX((double)w * h * 60 * 0.1, 6e6), 30e6);
    if (_bitrate > 0) target = MIN(target, _bitrate);
    NSDictionary *props = @{
        (id)kVTCompressionPropertyKey_RealTime: @YES,
        (id)kVTCompressionPropertyKey_ProfileLevel: (id)kVTProfileLevel_H264_High_AutoLevel,
        (id)kVTCompressionPropertyKey_AllowFrameReordering: @NO,
        (id)kVTCompressionPropertyKey_AverageBitRate: @((int)target),
        (id)kVTCompressionPropertyKey_ExpectedFrameRate: @60,
        (id)kVTCompressionPropertyKey_MaxKeyFrameInterval: @600,
        (id)kVTCompressionPropertyKey_ColorPrimaries: (id)kCVImageBufferColorPrimaries_ITU_R_709_2,
        (id)kVTCompressionPropertyKey_TransferFunction: (id)kCVImageBufferTransferFunction_ITU_R_709_2,
        (id)kVTCompressionPropertyKey_YCbCrMatrix: (id)kCVImageBufferYCbCrMatrix_ITU_R_709_2,
    };
    [props enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL *__unused stop) {
        VTSessionSetProperty(self->_encoder, (__bridge CFStringRef)key, (__bridge CFTypeRef)value);
    }];
    VTCompressionSessionPrepareToEncodeFrames(_encoder);
}

- (void)streamH264:(BOOL)h264 jpeg:(BOOL)jpeg maxSide:(int)maxSide bitrate:(int)bitrate {
    dispatch_async(_queue, ^{
        self->_h264 = h264;
        self->_jpeg = jpeg;
        if (maxSide > 0) self->_maxSide = maxSide;
        if (bitrate != self->_bitrate) { self->_bitrate = bitrate; self->_width = 0; }
        self->_needsKey = YES;
        [self capture:YES];
    });
}

- (void)requestKeyframe {
    dispatch_async(_queue, ^{
        self->_needsKey = YES;
        [self capture:YES];
    });
}

- (NSData *)imageOfType:(NSString *)type maxSide:(int)maxSide turn:(int)turn {
    __block NSData *out;
    dispatch_sync(_queue, ^{
        IOSurfaceRef surface = [self surface];
        if (surface) out = [self image:surface type:type maxSide:maxSide turn:turn];
    });
    return out;
}

// `turn` is the orientation the device is held in: the panel itself never
// turns, so a picture for someone to read has to be.
- (NSData *)image:(IOSurfaceRef)surface type:(NSString *)type maxSide:(int)maxSide turn:(int)turn {
    CVPixelBufferRef buffer = [self wrap:surface];
    if (!buffer) return nil;
    CGImageRef whole = NULL;
    VTCreateCGImageFromCVPixelBuffer(buffer, NULL, &whole);
    CFRelease(buffer);
    if (!whole) return nil;
    double w = CGImageGetWidth(whole), h = CGImageGetHeight(whole);
    double scale = maxSide > 0 ? MIN(1, maxSide / MAX(w, h)) : 1;
    size_t tw = MAX(1, (size_t)llround(w * scale)), th = MAX(1, (size_t)llround(h * scale));
    BOOL side = turn == 3 || turn == 4;
    CGColorSpaceRef space = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    // Drawn even at full size: the copy is what stops the simulator redrawing
    // under the encoder.
    CGContextRef context = CGBitmapContextCreate(NULL, side ? th : tw, side ? tw : th, 8, 0, space, kCGImageAlphaNoneSkipFirst | kCGBitmapByteOrder32Little);
    CGColorSpaceRelease(space);
    if (!context) { CGImageRelease(whole); return nil; }
    CGContextSetInterpolationQuality(context, kCGInterpolationHigh);
    if (turn == 2) CGContextTranslateCTM(context, tw, th);
    if (turn == 3) CGContextTranslateCTM(context, th, 0);
    if (turn == 4) CGContextTranslateCTM(context, 0, tw);
    CGContextRotateCTM(context, turn == 2 ? M_PI : turn == 3 ? M_PI_2 : turn == 4 ? -M_PI_2 : 0);
    CGContextDrawImage(context, CGRectMake(0, 0, tw, th), whole);
    CGImageRelease(whole);
    CGImageRef drawn = CGBitmapContextCreateImage(context);
    CGContextRelease(context);
    if (!drawn) return nil;
    NSMutableData *out = [NSMutableData data];
    CFStringRef uti = [type isEqualToString:@"png"] ? CFSTR("public.png") : CFSTR("public.jpeg");
    CGImageDestinationRef file = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out, uti, 1, NULL);
    BOOL ok = NO;
    if (file) {
        CGImageDestinationAddImage(file, drawn, (__bridge CFDictionaryRef)@{(id)kCGImageDestinationLossyCompressionQuality: @0.8});
        ok = CGImageDestinationFinalize(file);
        CFRelease(file);
    }
    CGImageRelease(drawn);
    return ok ? out : nil;
}

@end
