import Conversation from "./Conversation";
import type { DockProps } from "./useStudio";

export default function StudioDock(props: DockProps) {
  return <Conversation dock={props} />;
}
