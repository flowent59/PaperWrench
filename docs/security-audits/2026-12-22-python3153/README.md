# Runtime review: Python 3.15.3 / Debian 13.8

Prepared for the 0.7.0 release. It takes effect only with the maintainer's
explicit decision and the merge of [PR #138](https://github.com/flowent59/PaperWrench/pull/138).
There is no independent reviewer. Decisions expire on **2027-02-01 00:00 UTC**.

## What changed

[PR #137](https://github.com/flowent59/PaperWrench/pull/137) moved the pinned
bases from Python 3.15.2 / Debian 13.7 to Python 3.15.3 / Debian 13.8. In a
local Trivy scan of both base images with the same database, this removed every
Debian finding that had a published correction, including glibc, OpenSSL, zlib
and zstd. In the final image Trivy reports no finding with a correction.

## What remains

The CI scan reports **398 occurrences, 120 advisory identities**:

| | Count |
| --- | --- |
| Carried over from the 2026-10-29 review | 54 |
| New | 66 |
| Accepted risk: present, no reachable path found | 85 |
| Vulnerable code not shipped | 29 |
| Mitigated by the container hardening | 6 |

- 17 earlier decisions were dropped because their findings disappeared.
- Two Critical findings (`CVE-2026-151128`, `CVE-2026-151129`) concern Perl
  `Module::Load`, which cannot be imported in the image.
- Six of the eight Python findings are already corrected in 3.15.3 according to
  the [Debian tracker](https://security-tracker.debian.org/tracker/source-package/python3.15).
  `CVE-2026-147483` and `CVE-2026-19552` remain open; upgrade when Python
  3.15.4 is released.
- SQLite accounts for the largest group. The findings need hostile SQL or a
  crafted database file, neither of which PaperWrench accepts from users.

"No reachable path found" means the application source was searched and the
libraries mapped after importing the application were inspected. Native
dependencies were not exhaustively traced.

## Evidence and its limits

- [ci-findings.md](ci-findings.md): every finding, copied from the CI job log.
- [trivy.json.gz](trivy.json.gz) and [inventory.json](inventory.json): unfiltered
  Trivy report and image probe, from a local build of the same Dockerfile. That
  build skipped the `apt-get` upgrade step, which was unavailable there; its 202
  Trivy findings match the CI ones exactly, packages and versions included.
- The raw Grype JSON is kept only in the CI artifact, for 90 days. The Grype
  paths in [dispositions.json](dispositions.json) come from Syft 1.54.0, the
  cataloguer embedded in Grype 0.120.0. For the packages already reviewed on
  2026-10-29, all 151 path lists are identical to the approved ones.

Replaying the evaluator on these findings with the proposed policy gives `pass`,
zero blocking, for main `f1aa1b2` and for the 0.7.0 candidate (PR #130). This is
a preview: the first authoritative result is the main CI run after the merge.
