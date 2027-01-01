# Usagii Documentation

Welcome to the Usagii documentation hub. These guides cover setup, daily workflows, harness and provider architecture, design system standards, testing, performance, and internal primitives.

---

## Guides

| Document | Audience | Description |
| :--- | :--- | :--- |
| [**Getting Started**](GETTING_STARTED.md) | Users & Developers | Prerequisites (Windows 10/11, Bun, Rust, WebView2, optional WSL2), running in dev mode & isolated worktrees, building the desktop app and engine sidecar, scripts, and troubleshooting |
| [**Harnesses, Providers & Auth Boundary**](HARNESSES_AND_PROVIDERS.md) | Users & Contributors | How Usagii's locked auth boundary works (`OfficialBinaryRoute` vs. `DirectApiKeyRoute`), 47 built-in harnesses, custom ACP binaries, API/local endpoints, multi-harness bindings, and prompt-cache governance |
| [**Workspace & Workflows**](WORKSPACE_AND_WORKFLOWS.md) | Users & Contributors | The 3-pane workspace layout, 8-harness chat imports, Summary and Full history handoffs, mid-stream queueing/steering, checkpoint `/rewind`, clipboard error chip, session recaps, browser preview & takeover, and subagents (`/spawn:`) |

---

## Architecture, Quality & Engineering Reference

| Document | Description |
| :--- | :--- |
| [**Repository Architecture**](../ARCHITECTURE.md) | How the processes fit together, folder map, workspace packages (`@usagii/shared`, `@usagii/engine`, `@usagii/ui`), and Rust host (`src-tauri/`) |
| [**Agent & Engineering Rules**](../AGENTS.md) | Non-negotiable UI/systems invariants, verification loop, Solid 2.0 rules, and branching/release policy |
| [**Agent Skills**](../.agents/skills/) | Modular, task-scoped skills for coding agents (`usagii-ui-guidance`, `usagii-change-discipline`, `writing-for-agents`) |
| [**Product Specification**](../PRODUCT.md) | Platform scope, target users, product principles, Settings inventory, and accessibility commitments |
| [**Core Elements & Primitives Catalog**](PRIMITIVES.md) | Index to the split subsystem docs under [`docs/internals/`](internals/README.md) |
| [**Component Library & Drift Audit**](COMPONENT_LIBRARY.md) | Categorized reference of all primitives, controls, layout hosts, registries, chat inline blocks, and GenUI macros, with "Use This, Not That" rules and the live `?dev=kit` workbench |
| [**Design System**](DESIGN_SYSTEM.md) | Usagi Alabaster & Honey palette, typography, 4px grid, concentric 4-step (+ pill) radius grammar, component specifications, hybrid motion system, and WCAG 2.1 AA contrast guardrails |
| [**Copy, Vocabulary & Error Messages**](COPY_AND_ERRORS.md) | Plain-language UI labels, avoiding ambiguous shorthand (like `"ahead 3"`), and explaining *why* errors happen instead of showing bare exit codes |
| [**Responsive Layout & Accessibility**](RESPONSIVE_AND_ACCESSIBILITY.md) | Window-size and aspect-ratio safety, wrapping/clipping rules, keyboard navigation, focus restoration, and forced-colors/reduced-motion checklists |
| [**Performance & On-Demand Loading**](PERFORMANCE.md) | Lazy-loading trade-offs, zero idle cost on hidden panes, compositor-friendly motion, and the primitive-first approval gate |
| [**Testing & Verification Guide**](TESTING.md) | Test lanes (`test:core`, `test:ui:logic`, `test:ui:dom`, `test:integration`), `verify:ci` steps, `happy-dom` quirks, Solid diagnostics, and Node version requirements |
| [**Architecture Decision Records**](adr/README.md) | Template and index for permanent architectural decisions and trade-offs |
| [**VS Code Theme Mapping**](design/vscode-theme-mapping.md) | How imported VS Code / GitHub JSONC themes map to `--ura-*` semantic tokens and WCAG 2.1 AA safety contrast rules |
| [**Design Approvals**](design/approvals.md) | Tier-ordered visual mock approval log for tokens, primitives, and settings panels |
| [**Technical Spikes**](spikes/README.md) | Spike verdicts on abort semantics (`abort.md`), PTY behavior (`pty.md`), and WebView2 preview isolation (`preview-isolation.md`) |
| [**Feature Specs**](specs/) | Detailed specifications for composer controls (`composer-model-effort-permissions.md`), custom endpoints (`custom-endpoints.md`), and GenUI components (`genui-component-redesign.md`) |

---

## Project Governance, Releases & Legal

- [**Releasing Guide**](RELEASING.md)
- [**Contributing Guide**](../CONTRIBUTING.md)
- [**Security Policy**](../SECURITY.md)
- [**Trademark Policy & Third-Party Brand Notices**](../TRADEMARKS.md)
- [**License (MIT)**](../LICENSE)
- [**Third-Party Notices**](../THIRD_PARTY_NOTICES.md)
