#import "TreyamSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "TreyamSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/TreyamSourceTextSpec/Props.h>
#import <react/renderer/components/TreyamSourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface TreyamSourceTextRun () <RCTTreyamSourceTextRunViewProtocol>

@end

@implementation TreyamSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      TreyamSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const TreyamSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<TreyamSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<TreyamSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> TreyamSourceTextRunCls(void) {
  return TreyamSourceTextRun.class;
}

@end
