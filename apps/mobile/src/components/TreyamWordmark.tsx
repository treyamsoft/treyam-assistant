import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

export function TreyamWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 94.3941 / 56.96;
  return (
    <Svg
      accessibilityLabel="TREYAM"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="15.5309 37 94.3941 56.96"
    >
      <ThemedPath
        d="M51.2280 48.5000A11.5 11.5 0 1 1 74.2280 48.5000A11.5 11.5 0 1 1 51.2280 48.5000ZM15.5309 82.4600A11.5 11.5 0 1 1 38.5309 82.4600A11.5 11.5 0 1 1 15.5309 82.4600ZM86.9250 82.4600A11.5 11.5 0 1 1 109.9250 82.4600A11.5 11.5 0 1 1 86.9250 82.4600ZM65.8297 51.7603L30.1326 85.7203L23.9292 79.1997L59.6263 45.2397ZM65.8297 45.2397L101.5267 79.1997L95.3233 85.7203L59.6263 51.7603ZM27.0309 77.9600L98.4250 77.9600L98.4250 86.9600L27.0309 86.9600Z"
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
