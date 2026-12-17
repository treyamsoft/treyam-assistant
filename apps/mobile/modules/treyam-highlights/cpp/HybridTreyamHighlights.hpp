#pragma once

#include "HybridTreyamHighlightsSpec.hpp"

namespace margelo::nitro::treyamhighlights {

class HybridTreyamHighlights : public HybridTreyamHighlightsSpec {
public:
  HybridTreyamHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::treyamhighlights
