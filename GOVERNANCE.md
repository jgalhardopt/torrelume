# Governance

Torrelume has one maintainer, the owner of this repository. He decides what goes in, reviews every
change, cuts the releases and handles security and conduct reports.

How decisions are made:

- Anyone can propose a change in an issue or a discussion. The answer comes with a reason, also when it is no.
- Decisions that shape the code are written down as [architecture decision records](docs/adr/README.md).
- The project is for one person who runs AI agents. Proposals are measured against that first.

What will stay true:

- The project is licensed under Apache-2.0. There is no paid edition, no feature kept back and no contributor
  agreement that would allow one.
- The app sends no telemetry. (Next.js, the framework, reports anonymous usage to its makers when you build or develop. The Docker
  build turns that off; elsewhere set `NEXT_TELEMETRY_DISABLED=1`.)

If other people contribute regularly and well, they will be invited to become maintainers, and this file will say how
that works. If the maintainer can no longer look after the project, he will say so in the README and archive the
repository or hand it to someone who can.
