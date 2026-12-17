#pragma once

#include <TreyamHighlights/HybridTreyamHighlightsSpec.hpp>

namespace margelo::nitro::app::treyamhighlights {

class HybridTreyamHighlights : public HybridTreyamHighlightsSpec {
public:
  HybridTreyamHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::app::treyamhighlights
