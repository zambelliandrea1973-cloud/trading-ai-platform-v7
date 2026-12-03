import { Andrea10Page } from "@/pages/andrea10";

/** Same DEMO/OFF handlers and confirmation as the standalone native channel.
 * The independent PAPER service is deliberately never imported or controlled here. */
export function Andrea10DemoControls() {
  return <div data-testid="axi-andrea10-demo-controls"><Andrea10Page embedded /></div>;
}
