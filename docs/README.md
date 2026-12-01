# RapidCode documentation

**Using RapidCode?** Read the [user guide](guide/README.md): installation, usage, models and memory, tools and permissions, configuration, troubleshooting.

**Building RapidCode?** Start with the [build SOP](SOP.md) for what gets built and in what order, then read the blueprint for how.

## Documentation rule

Every user-visible change updates the user guide, the CHANGELOG and, when design changes, the blueprint, in the same commit. Milestone status lives in [SOP.md](SOP.md) and the [guide index](guide/README.md).

## Blueprint

| # | Document | Covers |
| --- | --- | --- |
| 00 | [Vision and scope](blueprint/00-vision-and-scope.md) | goals, non-goals, principles |
| 01 | [Architecture](blueprint/01-architecture.md) | layers, modules, data flow, errors |
| 02 | [Rapid Router integration](blueprint/02-rapidrouter-integration.md) | endpoints, auth, request and response contract, billing semantics |
| 03 | [Agent loop and tools](blueprint/03-agent-loop-and-tools.md) | turn engine, tool contract, permission model |
| 04 | [Model switching and modalities](blueprint/04-model-switching-and-modalities.md) | picker, modes, media handlers |
| 05 | [Security and threat model](blueprint/05-security-and-threat-model.md) | threats, controls, review gates |
| 06 | [Configuration and state](blueprint/06-config-and-state.md) | precedence, files, memory, hooks |
| 07 | [Terminal UX](blueprint/07-ux-spec.md) | commands, flags, exit codes, approvals |
| 08 | [Testing and quality](blueprint/08-testing-and-quality.md) | pyramid, mock server, required cases |
| 09 | [Performance and efficiency](blueprint/09-performance-and-efficiency.md) | token cost, caching, compaction, speed |
| 10 | [Roadmap and risks](blueprint/10-roadmap.md) | releases, ideas, risk register |
| 11 | [Terminal parity](blueprint/11-terminal-parity.md) | what can be done from a shell, and the fallback where it cannot |

## Procedures and decisions

- [Operating procedures](sop/README.md)
- [Architecture decision records](adr/README.md)
- [References and acknowledgements](REFERENCES.md)
