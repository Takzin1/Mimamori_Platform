# MimamoriPlatform — Mimamori-kun

**Technology for Humanity.** Give people more time for care.

[日本語](README.md) · [Demo guide in Japanese](docs/USER_GUIDE.md) · [Architecture](ARCHITECTURE.md) · [Roadmap](ROADMAP.md)

MimamoriPlatform helps Japanese long-term care and welfare providers update operational documents when regulations change. It compares versions of laws and notices, identifies passages to review, and proposes targeted edits for documents such as operating rules, staff manuals, and mandatory disclosures. Each proposed edit carries its source evidence. Independent checks and approval by an authorized reviewer govern application of the edit.

> Retrieve comprehensively. Rewrite minimally. Verify independently. Preserve evidence.

```mermaid
flowchart LR
  A["Official sources"] --> B["Versioning and diff"]
  B --> C["Impact analysis"]
  C --> D["Targeted edit proposal"]
  D --> E["Independent verification"]
  E --> F["Human approval"]
  F --> G["Revised document and audit trail"]
```

## Status

| Area | Scope |
| --- | --- |
| Implemented | Versioned e-Gov API v2 and selected official Ministry of Health, Labour and Welfare documents, structural diffs, lexical and character-vector retrieval, time-aware impact analysis, bounded dependency traversal, dry-runs |
| Implemented | Approvals and document access controls, multi-run DOCX patching, unchanged-structure checks, conflict and duplicate prevention, JSON and CSV audit exports |
| Experimental | Regulatory obligation extraction, semantic diffs, evidence-aware retrieval, a persistent incremental index, cross-document consistency checks and opt-in review telemetry |
| Awaiting validation | Facility documents, a production Supabase and Bedrock trial, measured workload and operating cost, and a deployed schedule for source monitoring |
| Future | Municipal adapters and regulatory overlays, an external API, MCP integration and connections to care software |

The Next.js app uses Supabase Auth and PostgreSQL for authenticated environments. Bedrock is optional and its supported input is limited to verified public legal excerpts. The original LINE wellbeing checks, family notifications and case-management paths are also in the app. [Architecture](ARCHITECTURE.md)

## Try the synthetic demo

Use Node.js 22 or newer and npm. These environment values let the app initialize without a live Supabase account.

```bash
git clone --branch feat/regulatory-workspace-phase-iv https://github.com/Takzin1/Mimamori_Platform.git
cd Mimamori_Platform
npm ci
cat > .env.local <<'ENV'
NEXT_PUBLIC_SUPABASE_URL=https://db.test.invalid
NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only
SUPABASE_SERVICE_ROLE_KEY=synthetic-build-only
REGULATORY_DEMO=true
ENV
npm run dev -- --port 3000
```

Open `http://localhost:3000/regulatory` and select **デモを開始**. The fictional amendment changes the retention period for inspection records from 30 to 60 days. Follow the impact report, independently check the proposed edit, approve and download the revised file, then inspect the audit history.

![Actual application screen showing a fictional regulatory amendment](docs/images/regulatory-demo.png)

Run `npm run lint`, `npm test`, and `npm run build`. Run `npm ci --prefix aws/normalizer` before `npm run test:aws`. The Japanese demo guide covers Chromium and the disposable PostgreSQL 17 checks. [Demo and tests](docs/USER_GUIDE.md)

## What the evaluation found

Phase I includes eight synthetic scenarios. Phase II reproduced F1 of 0.688 on 12 synthetic cases and 0.533 on eight public queries over 64 comparisons. Full and incremental calculation produced the same results in 30 trials, with 15,120 versus 30 character-vector calculations. Phase III used a new 64-pair public set. Exploratory candidate recall was 1.00, while final F1 for the experimental method was 0.400, compared with 0.842 for the existing method on that set. The existing method remains the default. The public labels are provisional. Facility-level accuracy and time savings remain unmeasured. [Evaluation data and Colab](BENCHMARK_REPORT_PHASE_III.md)

## Phase IV workspace trial

Select **確認キューのデモ** to open the three review tiers and compare both legal versions, the current paragraph, and the proposed character-level edit. Short references remain visible for review. Only candidates with independent evidence and verified applicability can produce an edit.

On the new 30-pair public set, Phase IV recovered all six positive documents at the candidate and review stages, with six false positives and final F1 of 0.667. The established analysis remains the default. The synthetic edit trial retained all four unrelated segments and applied zero unapproved changes. [Phase IV benchmark and notebook](BENCHMARK_REPORT_PHASE_IV.md)

## Research and project history

The project began with LINE wellbeing checks in 2026, developed family and local support workflows, and added version-aware regulatory document support across Phases I–III. Future field studies will measure review workload and accuracy and inform a sustainable operating model, peer-reviewed publication, international exchange, and policy recommendations for Japan's Ministry of Health, Labour and Welfare and local governments. Study design will account for differences in local institutions and practice. [Project history](docs/history/case-core.md) · [Roadmap](ROADMAP.md)

Project founder and lead **Takahito Yumita** (弓田 隆仁), Economics and Management, Graduate School of Regional Design Sciences, Fukushima University. Research interests include AI-assisted decision-making, management, social innovation, RegTech and technology implementation.

MimamoriPlatform helps organize evidence and prepare edits. It does not provide legal advice or certify legal or audit compliance. Authorized reviewers make the final decision. A project-wide license has not been established. Check with the rights holders before reuse or redistribution. [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Citation](CITATION.cff)
