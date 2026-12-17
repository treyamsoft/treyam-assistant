#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface TreyamSourceTextManager : RCTViewManager
@end

@implementation TreyamSourceTextManager

RCT_EXPORT_MODULE(TreyamSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface TreyamSourceTextRunManager : RCTViewManager
@end

@implementation TreyamSourceTextRunManager

RCT_EXPORT_MODULE(TreyamSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
