import { z } from "zod";

const measure = z.number().nonnegative().finite();
export const priceCard = z.object({
  model: z.string().min(1), checkedOn: z.iso.date(),
  source: z.url({ protocol: /^https$/ }), currency: z.string().regex(/^[A-Z]{3}$/),
  inputPerMillion: measure, outputPerMillion: measure,
}).strict();
export type PriceCard = z.infer<typeof priceCard>;

export function operationCost(input: {
  model: string | null;
  inputTokens: number | null; outputTokens: number | null;
  llmCalls: number; embeddings: number; reused: number;
  dbReads: number; elapsedMs: number; storageBytes: number | null;
}, pricing?: PriceCard) {
  const tokensKnown = input.inputTokens !== null && input.outputTokens !== null;
  const estimate = input.llmCalls === 0 ? { amount: 0, currency: null, source: null, checkedOn: null }
    : pricing && priceCard.safeParse(pricing).success && tokensKnown && pricing.model === input.model ?
      { amount: (input.inputTokens! * pricing.inputPerMillion + input.outputTokens! * pricing.outputPerMillion) / 1_000_000,
        currency: pricing.currency, source: pricing.source, checkedOn: pricing.checkedOn } : null;
  return { ...input, cacheHitRate: input.embeddings + input.reused ? input.reused / (input.embeddings + input.reused) : null,
    providerEstimate: estimate, actualInvoice: null, storageCharge: null };
}
