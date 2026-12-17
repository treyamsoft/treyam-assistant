#pragma once

#include <react/renderer/components/TreyamSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/TreyamSourceTextSpec/Props.h>
#include <react/renderer/components/TreyamSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char TreyamSourceTextRunComponentName[];

using TreyamSourceTextRunShadowNode =
    ConcreteViewShadowNode<TreyamSourceTextRunComponentName, TreyamSourceTextRunProps,
                           TreyamSourceTextRunEventEmitter, TreyamSourceTextRunState>;
} // namespace facebook::react
