// Adapted from serve-sim (https://github.com/EvanBacon/serve-sim), Copyright
// Evan Bacon, Apache License 2.0. See NOTICE.md beside this file.
#import <CoreGraphics/CoreGraphics.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>
#import <objc/message.h>

NS_ASSUME_NONNULL_BEGIN

/// What each frame on stdout holds: a big-endian u32 length, this byte, payload.
typedef NS_ENUM(uint8_t, SimTag) {
    SimTagDescription = 1, // avcC record, before the first keyframe of a size
    SimTagKey = 2,
    SimTagDelta = 3,
    SimTagJPEG = 4,
    SimTagEvent = 5, // JSON
    SimTagReply = 6, // JSON carrying the request's `id`
    SimTagImage = 7, // u32 request id, then the encoded image
};

void SimWrite(SimTag tag, NSData *payload);
void SimEvent(NSDictionary *event);
/// False while the reader is behind, when a delta would only add to the wait.
BOOL SimVideoHasRoom(void);

NSError *SimError(NSString *message);
/// Loads CoreSimulator and SimulatorKit from the selected Xcode.
void SimLoadFrameworks(void);
NSObject *_Nullable SimFindDevice(NSString *udid, NSError **error);
id _Nullable SimCall(id target, NSString *selector);

@interface SimScreen : NSObject
- (instancetype)initWithDevice:(NSObject *)device;
- (BOOL)start:(NSError **)error;
/// `h264` and `jpeg` pick what is sent; both off keeps capture idle.
- (void)streamH264:(BOOL)h264 jpeg:(BOOL)jpeg maxSide:(int)maxSide bitrate:(int)bitrate;
- (void)requestKeyframe;
/// The screen as an encoded image, cropped to `rect` (0–1) and scaled to fit `maxSide`.
- (nullable NSData *)imageOfType:(NSString *)type maxSide:(int)maxSide turn:(int)turn;
@end

@interface SimInput : NSObject
- (nullable instancetype)initWithDevice:(NSObject *)device error:(NSError **)error;
- (BOOL)touch:(NSString *)phase x:(double)x y:(double)y edge:(uint32_t)edge;
- (BOOL)touch:(NSString *)phase x:(double)x y:(double)y x2:(double)x2 y2:(double)y2;
- (void)scrollX:(double)dx y:(double)dy atX:(double)x y:(double)y;
/// Drags from one point to the other over `duration` seconds. Blocks.
- (BOOL)dragFrom:(CGPoint)from to:(CGPoint)to duration:(double)duration hold:(double)hold edge:(uint32_t)edge;
- (BOOL)key:(uint32_t)usage down:(BOOL)down;
- (BOOL)press:(NSString *)button frontmost:(nullable NSString *)frontmost;
- (BOOL)rotate:(uint32_t)orientation;
- (BOOL)setHardwareKeyboard:(BOOL)connected;
@end

@interface SimTree : NSObject
- (instancetype)initWithDevice:(NSObject *)device;
- (nullable NSDictionary *)describe:(NSError **)error;
- (nullable NSDictionary *)elementAt:(CGPoint)point error:(NSError **)error;
- (nullable NSString *)frontmost;
@end

NS_ASSUME_NONNULL_END
