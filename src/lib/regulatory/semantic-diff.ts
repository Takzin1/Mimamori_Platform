import { compileObligation, validateObligation, type Obligation } from "./obligations";
import { normalizeTerm } from "./terminology";
import { canonical, type Change, type Regulation } from "./model";

export type SemanticKind = "ENTITY" | "ACTION" | "OBJECT" | "SCOPE_EXPANDED" | "SCOPE_REDUCED" | "SCOPE_CHANGED" |
  "DEADLINE" | "QUANTITY" | "DUTY_TO_EFFORT" | "EFFORT_TO_DUTY" | "PROHIBITION_ADDED" | "PROHIBITION_REMOVED" |
  "MODALITY" | "EXCEPTION" | "REFERENCE" | "DELEGATION" | "TRANSITION" | "ADDED" | "REMOVED" | "UNRESOLVED";
export interface SemanticChange {
  changeId: string;
  before: Obligation | null;
  after: Obligation | null;
  kinds: SemanticKind[];
  status: "EVIDENCED" | "NON_SUBSTANTIVE" | "HUMAN_REVIEW_REQUIRED";
}

const quotes = (spans: { quote: string }[]) => spans.map(span => normalizeTerm(span.quote));
const evidenceValue = (span: { quote: string } | null) => span ? normalizeTerm(span.quote) : null;
const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);

export function semanticDiff(before: Regulation, after: Regulation, changes: Change[]): SemanticChange[] {
  return changes.map(change => {
    const left = change.before ? compileObligation(before, change.before) : null;
    const right = change.after ? compileObligation(after, change.after) : null;
    const kinds: SemanticKind[] = [];
    if (!change.substantive) return { changeId: change.id, before: left, after: right, kinds, status: "NON_SUBSTANTIVE" };
    if (!left || !right) {
      const modality = (left ?? right)?.obligation_type;
      kinds.push(!left ? "ADDED" : "REMOVED");
      if (modality === "PROHIBITION") kinds.push(!left ? "PROHIBITION_ADDED" : "PROHIBITION_REMOVED");
    } else {
      for (const [field, kind] of [["obligated_entity", "ENTITY"], ["regulated_action", "ACTION"], ["regulated_object", "OBJECT"]] as const)
        if (left[field] && right[field] && evidenceValue(left[field]) !== evidenceValue(right[field])) kinds.push(kind);
      if (evidenceValue(left.deadline) !== evidenceValue(right.deadline)) kinds.push("DEADLINE");
      const quantities = (value: Obligation) => value.numeric_constraints.map(item => [normalizeTerm(item.quantity), item.unit, item.operator]);
      if (!equal(quantities(left), quantities(right))) kinds.push("QUANTITY");
      if (left.obligation_type !== right.obligation_type) {
        if (left.obligation_type === "DUTY" && right.obligation_type === "EFFORT") kinds.push("DUTY_TO_EFFORT");
        else if (left.obligation_type === "EFFORT" && right.obligation_type === "DUTY") kinds.push("EFFORT_TO_DUTY");
        else if (right.obligation_type === "PROHIBITION") kinds.push("PROHIBITION_ADDED");
        else if (left.obligation_type === "PROHIBITION") kinds.push("PROHIBITION_REMOVED");
        else if (left.obligation_type !== "UNKNOWN" && right.obligation_type !== "UNKNOWN") kinds.push("MODALITY");
      }
      if (!equal(quotes(left.exceptions), quotes(right.exceptions))) kinds.push("EXCEPTION");
      if (!equal(quotes(left.referenced_provisions), quotes(right.referenced_provisions))) kinds.push("REFERENCE");
      if (!equal(quotes(left.delegated_rules), quotes(right.delegated_rules))) kinds.push("DELEGATION");
      if (change.before?.timing === "transition" || change.after?.timing === "transition" ||
          !equal([left.effective_period.transitionFrom, left.effective_period.transitionUntil],
            [right.effective_period.transitionFrom, right.effective_period.transitionUntil])) kinds.push("TRANSITION");
    }

    const from = new Set(before.scope.services), to = new Set(after.scope.services);
    const narrower = [...to].every(service => from.has(service));
    const wider = [...from].every(service => to.has(service));
    if (before.scope.jurisdiction !== after.scope.jurisdiction || before.scope.conditions !== after.scope.conditions ||
      !equal(left?.applicability_conditions.quoted.map(item => item.quote), right?.applicability_conditions.quoted.map(item => item.quote)))
      kinds.push("SCOPE_CHANGED");
    else if (from.size && to.size && wider && !narrower) kinds.push("SCOPE_EXPANDED");
    else if (from.size && to.size && narrower && !wider) kinds.push("SCOPE_REDUCED");
    else if (!narrower || !wider) kinds.push("SCOPE_CHANGED");

    if (!kinds.length) kinds.push("UNRESOLVED");
    const supported = (!left || left.extraction_status === "EXTRACTED" && validateObligation(before, change.before!, left)) &&
      (!right || right.extraction_status === "EXTRACTED" && validateObligation(after, change.after!, right));
    return { changeId: change.id, before: left, after: right, kinds,
      status: supported && !kinds.includes("UNRESOLVED") ? "EVIDENCED" : "HUMAN_REVIEW_REQUIRED" };
  });
}
