// The production icon, as GitHub shows the TREYAM app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/treyam-black-web-apple-touch-180.png";

export function TreyamAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
