import type { PilotSwitchKey } from "./pilotCapabilityManifest";

/** SCRUM-810 manifest shapes and door builders, kept in a leaf module so the manifest itself stays a data file. */
export interface PilotDoor {
  /** `<convex module>.<export>` of the public Convex function. */
  readonly name: string;
  /** Any one of these identifiers must appear in the door's source. */
  readonly guards: readonly string[];
  /**
   * `whole`: the door refuses every call while the switch is on, so no screen may offer it.
   * `conditional`: the door refuses only the ruled branch and is shared with enabled behaviour.
   */
  readonly scope: "whole" | "conditional";
}

export interface PilotUiCaller {
  /** A component under components/ or app/ that references `api.<door>`. */
  readonly file: string;
  readonly doors: readonly string[];
  /** Text that must stay in `gateFile` (default: `file`). The gate that hides or disables the action. */
  readonly gate: string;
  readonly gateFile?: string;
}

export interface PilotCapability {
  readonly id: string;
  readonly switches: readonly PilotSwitchKey[];
  /** `ServerError_*` keys that must exist in the EN and AR dictionaries. */
  readonly refusalKeys: readonly string[];
  /** Copy that lives beside the switch instead of in the dictionaries (partner distribution only). */
  readonly refusalCopy?: Readonly<{ en: string; ar: string }>;
  readonly doors: readonly PilotDoor[];
  readonly uiCallers?: readonly PilotUiCaller[];
}

export const whole = (name: string, ...guards: string[]): PilotDoor => ({ name, guards, scope: "whole" });
export const conditional = (name: string, ...guards: string[]): PilotDoor => ({ name, guards, scope: "conditional" });
