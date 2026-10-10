import { createElement, type ComponentType, type ReactNode } from "react";
import type { SupportedSkillName } from "@/services/skill-runner/skills";
import type { SkillViewActions, SkillViewProps } from "./types";
import { GenericReportView } from "./GenericReportView";

// Skill name -> dedicated report view. A skill without an entry here still
// renders, through GenericReportView. To add a dedicated view, create
// ./<skill-name>.tsx and add one import line and one entry below, both in
// alphabetical order by skill name. See docs/ADDING_A_SKILL.md.
import { AosPacketReviewView } from "./aos-packet-review";
import { ClaimEvaluationView } from "./claim-evaluation";
import { I130ExpediteBuildView } from "./i130-expedite-build";
import { PacketReviewView } from "./packet-review";
import { VawaPacketReviewView } from "./vawa-packet-review";

type SkillViewMap = { [N in SupportedSkillName]?: ComponentType<SkillViewProps<N>> };

export const SKILL_VIEWS: SkillViewMap = {
  "aos-packet-review": AosPacketReviewView,
  "claim-evaluation": ClaimEvaluationView,
  "i130-expedite-build": I130ExpediteBuildView,
  "packet-review": PacketReviewView,
  "vawa-packet-review": VawaPacketReviewView,
};

type AnySkillView = ComponentType<{ output: unknown; actions: SkillViewActions }>;

function lookupView(skillName: string): AnySkillView | undefined {
  return (SKILL_VIEWS as Record<string, AnySkillView | undefined>)[skillName];
}

export function hasSkillView(skillName: string): boolean {
  return lookupView(skillName) !== undefined;
}

/**
 * Renders the skill's dedicated view, or returns null if it has none. Only
 * pass output that matches the skill's current schema (see
 * outputMatchesCurrentSchema); anything else belongs in GenericReportView.
 * createElement rather than JSX on a looked-up variable: the views are
 * module-level components, never created during render.
 */
export function renderSkillView(skillName: string, output: unknown, actions: SkillViewActions): ReactNode | null {
  const view = lookupView(skillName);
  return view ? createElement(view, { output, actions }) : null;
}

export { GenericReportView };
export type { SkillViewActions, SkillViewProps };
