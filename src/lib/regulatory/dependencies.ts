import { z } from "zod";
import { id } from "./model";

const endpoint = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("document"), id, segmentId: id.optional() }).strict(),
  z.object({ kind: z.literal("clause"), id, path: z.string().min(1).max(500) }).strict(),
]);
export const dependencyInput = z.object({
  from: endpoint, to: endpoint, evidence: z.string().trim().min(1).max(500),
}).strict();

export type DependencyInput = z.infer<typeof dependencyInput>;
export type Dependency = DependencyInput & {
  kind: "EXPLICIT" | "INFERRED" | "CONFIRMED";
  registeredAt?: string;
  actor?: string;
};

export function dependencyKey(endpoint: DependencyInput["from"]) {
  return endpoint.kind === "document" ? "doc:" + endpoint.id : "clause:" + endpoint.id + ":" + endpoint.path;
}
