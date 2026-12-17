#pragma once

#include "TreyamSourceTextRunShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using TreyamSourceTextRunComponentDescriptor =
    ConcreteComponentDescriptor<TreyamSourceTextRunShadowNode>;

void TreyamSourceTextRunSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
