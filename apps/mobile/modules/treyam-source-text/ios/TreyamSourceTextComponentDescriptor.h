#pragma once

#include "TreyamSourceTextShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using TreyamSourceTextComponentDescriptor =
    ConcreteComponentDescriptor<TreyamSourceTextShadowNode>;

void TreyamSourceTextSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
