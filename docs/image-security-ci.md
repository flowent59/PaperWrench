# Runtime image security audits

**Current status (2026-10-29):** [PR #124](https://github.com/flowent59/PaperWrench/pull/124)
approved the Python 3.15.2/Debian 13 runtime with 71 decisions and 306 exact
occurrences after supported removal of unused utilities. The
[published 0.6.4 image](security-audits/2026-10-29-debian-recheck/README.md)
passes the [digest-pinned scan](https://github.com/flowent59/PaperWrench/actions/runs/40867749746)
with zero blocked findings and zero errors. Raw main, candidate and published
image evidence is versioned in that review.

The [#108 Debian recheck](security-audits/2026-10-29-debian-recheck/README.md)
in [PR #124](https://github.com/flowent59/PaperWrench/pull/124) binds the current
runtime scope after supported removal of unused tools: 306 occurrences, still
71 identities, against the same Grype/Trivy DB snapshots as the published
baseline. The separate policy PR is merged.
The maintainer has removed the scheduled follow-up review. The existing
2026-11-10 expiry remains recorded; after that date the scan reports a warning
while retaining the findings and exact decision matches.

[Policy](security-image-policy.md) · [initial reviewed decisions](security-audits/2026-10-04-residual/dispositions.json)

## Execution and evidence

`CI / Docker image` audits the **image ID returned by the existing build step**,
after the startup, installed-release, native TLS, SQLite restore and hardening
checks. `VCS_REF` records the exact checkout revision, including GitHub's PR merge
commit. The audit still executes when a functional check fails after a successful
build. Its step is advisory: an audit failure remains visible in the job summary
and retained artifact but does not fail the Docker job. The functional checks
still fail that job when broken. The audit never pushes an image.

`Published image security` runs on manual dispatch only; its daily schedule was
removed in [PR #135](https://github.com/flowent59/PaperWrench/pull/135).
It resolves `ghcr.io/flowent59/paperwrench:latest` once, pulls the immutable registry
digest for Linux amd64, then scans its local image ID. Both identities and the OCI
revision are retained. The published revision's Git tree is fetched if necessary;
it is never treated as the current main revision just because a tag says latest.
This separate monitoring workflow may fail to flag findings or technical errors;
the release workflow does not depend on it.

Both workflows use `contents: read`, without registry login, publication tokens,
application credentials or `pull_request_target`. Fork PRs run the Docker build
and scans with the same read-only permission. The public published image needs
no registry secret. The disposable inventory container has no network, a fresh
anonymous `/data` volume, read-only root, private `/tmp`, all capabilities dropped
and `no-new-privileges`; it is removed with its volume after the probe.

The composite action always uploads `image-security-audit` (CI) or
`published-image-security-<run-id>` (manual), retained **90 days**:

- separate, unfiltered `grype.json` and `trivy.json`, plus stderr logs;
- `metadata.json`: exact image inspection, source/approval commits, runtime tree
  hash, pinned base references, tool releases/checksums, scanner exits and DB metadata;
- scanner version JSON, DB manifest/download log and `databases.json`;
- `inventory.json`: Debian packages, Python distributions, package file lists,
  native versions/symbols, installed tooling and relevant scope probes;
- `container.json`: the inspected deployment controls used for the probe;
- `image.json`: image inspection retained before source/revision validation;
- copies of the **approved** policy/decisions, `result.json`, `summary.md`, `SHA256SUMS`.

Files that could not be produced are absent after an early technical failure;
the nonzero result and diagnostic summary remain available. The summary is also
attached to the Actions run. Artifact upload failure is fatal. JSON is the source
of truth; SARIF is not needed for these package findings. No severity, package,
fix-status, ignore/VEX or `.grype.yaml` filter is applied. Scanner commands run in
a clean directory with explicit empty configuration and Trivy ignore file.

`Security / image policy regressions` retains a JUnit report for the blocking
tests for 90 days. Historical scans in tests use the deliberately frozen #100
evidence/time; they cannot serve as a fresh current security gate.

## Tools and database acquisition

Linux amd64 archives are downloaded from their upstream GitHub releases and
verified before extracting only the regular scanner binary:

| Tool | Release asset | SHA-256 |
| --- | --- | --- |
| [Grype 0.120.0](https://github.com/anchore/grype/releases/tag/v0.120.0) | `grype_0.120.0_linux_amd64.tar.gz` | `a5a1218dce63acdac152a6b3b5bb366e7267e36f4069848cf455543b3fa5700e` |
| [Trivy 0.75.0](https://github.com/aquasecurity/trivy/releases/tag/v0.75.0) | `trivy_0.75.0_Linux-64bit.tar.gz` | `c6e65abddb348e25f10549df887045629cf28cc72453cd1c63acb717316b3f3f` |

Every invocation creates empty scanner caches. Grype's active v6 manifest is
fetched from `https://grype.anchore.io/databases/v6/latest.json`; its archive is
verified against the manifest SHA-256, then imported. Trivy downloads its v2 DB
through its OCI client, which verifies content digests. Its downloaded metadata
must have supported schema and a fresh `UpdatedAt`. Grype's scanned DB must also
be valid and match the acquired manifest's build time. Both DB timestamps must
be at most 24 hours old and at most five minutes ahead. Auto-update is disabled
for the scans after acquisition; there is no fallback cache.

To update tools, change the release version/asset/checksum in `scripts/scan_image.py`
and the compatible versions/schema checks in `scripts/image_security.py`, verify
upstream releases/checksums and report compatibility, update these docs/tests,
and obtain fresh scan evidence in a PR. DBs refresh every run; their content
digests and dates, rather than a moving release tag, identify each snapshot.

## Exit codes and review boundaries

| Exit | Meaning |
| --- | --- |
| `0` | Verified scan; every occurrence has an applicable decision or current review deadline |
| `1` | Unexcepted threshold finding, overdue review or newly reported correction |
| `2` | Technical failure or invalid/unverifiable policy |

These exit codes describe the security assessment. In CI, the image audit step
uses `continue-on-error`, so exit `1` or `2` does not fail the Docker job or
prevent deployment. The published-image workflow reports the audit exit code as
its own status and retains its evidence. Expiry requires a new risk review but
does not automatically block a release.

Critical/High/Unknown findings block without an exact approved decision,
including findings with no fix. The highest reported severity is used across
verified aliases. Every scanner/package/version/type/path occurrence must match.
The current 71 decisions expire on **2026-11-10 at 00:00 UTC**, including Low
entries. Expired decisions appear in the audit warnings and remain visible in
the occurrence table. Expiry does not suppress new or changed findings.

For new Medium/Low/Negligible identities, a maintainer must first record the actual
earliest discovery time in the approved policy's `first_seen` map. Until that
initial classification is approved the gate blocks, so repeated scans cannot
reset the 30-day deadline. A first-seen date grants at most 30 days for a documented
disposition; it never exempts High/Critical/Unknown or an unmatched decision. Use
retained raw evidence to establish that date; never move it forward on rescan.

On a PR, policy and registry come from `pull_request.base.sha`, **not its modified
files**. On main/published-image runs, they come from the checked-out main commit. Manual CI
runs on another branch use `origin/main`; manual published scans explicitly check
out main. Choosing an unmerged branch cannot approve that branch's exceptions. The first
PR bootstraps only from the immutable reviewed #100 commit
`1cfb40cbf6187acc499f491fa24b7a56ae35efd6`, requiring the same runtime tree and
registry checksum. `.security/reviewed-runtime.json` binds the approved registry
checksum to Git blob identities for Dockerfile, `.dockerignore`, Compose,
backend and frontend. Changes to those inputs invalidate the reviewed runtime;
runtime absence, symbols, installed tools and deployment controls are also probed.
Digest changes from CI labels alone do not renew or broaden exceptions.

For a release transition, the approved policy can also contain
`additional_runtime_trees`: a bounded list of **exact SHA-256 Git tree snapshots**,
each with its reviewed source commit, assessment, owner, evidence and UTC expiry.
This allows current main and an independently reviewed release candidate to use
the same unchanged decisions during preparation. Wildcards, duplicate/invalid
hashes and missing ownership/evidence block. Expired scope snapshots are
warnings; package, path, severity and native/deployment controls still apply.

Prepare and review the new snapshot in a **separate policy PR**, while main's
existing runtime remains applicable. Its CI reads the already approved base
policy. After that PR is approved and merged, update the release branch from main
and run its authoritative gate against the newly approved scope. A release PR
cannot approve its own new fingerprint by modifying its policy file. Raw reports
evaluated locally with a proposed snapshot are explicitly labelled review previews.

To correct an image or reassess #107/#108, preserve raw findings, verify new
inventory/app/native scope, add a new dated registry snapshot with exact
occurrences/evidence/dispositions and
remove obsolete decisions. Update the registry checksum and runtime tree hash
with fresh proof and explicit review, pointing `registry_path` at that snapshot.
Keep historical snapshots as evidence. Do not extend expiry automatically. A PR
proposing new decisions can remain blocked against its old approved base: its
candidate policy is only a review proposal. Merge approval is required before
those decisions can pass an authoritative main/published-image gate. Never bypass this
boundary by supplying the candidate commit as the approved PR ref.

## Local commands (Linux amd64 / WSL with Docker)

Run from a full Git checkout with Python 3.11+, Docker/Buildx and network access.
The scanner installation occurs outside the runtime image. Choose an already
reviewed immutable main/base commit for `APPROVED_REF`.

```bash
git fetch origin main
APPROVED_REF=$(git rev-parse origin/main)
docker build --build-arg VCS_REF="$(git rev-parse HEAD)" -t paperwrench:audit .
IMAGE_ID=$(docker image inspect paperwrench:audit --format '{{.Id}}')
python scripts/scan_image.py --image "$IMAGE_ID" --approved-ref "$APPROVED_REF" --output image-audit

# Published-image workflow equivalent: immutable registry digest is resolved internally.
python scripts/scan_image.py --published --image ghcr.io/flowent59/paperwrench:latest \
  --approved-ref "$APPROVED_REF" --output published-audit

# Gate regression evidence; only test fixtures use a frozen historical timestamp.
python -m pytest tests/backend/unit/test_image_security.py --noconftest \
  --junitxml=image-policy-tests.xml

# Review helpers: Git objects avoid Windows checkout newline differences.
PYTHONPATH=scripts python -c 'from scan_image import runtime_tree; import subprocess; print(runtime_tree(subprocess.check_output(["git", "rev-parse", "HEAD"]).decode().strip()))'
git show HEAD:docs/security-audits/2026-10-04-residual/dispositions.json | sha256sum
```

Compute `registry_sha256` from the committed Git blob. On Windows, checkout
line endings can differ from the blob; hashing the working file with
`Get-FileHash` produces the wrong value. A cross-platform command is:

```bash
python -c "import hashlib,subprocess; p='docs/security-audits/2026-10-27-python314/dispositions.json'; print(hashlib.sha256(subprocess.check_output(['git','show','HEAD:'+p])).hexdigest())"
```

CI checks this binding directly before the image-policy regression tests.

Use separate output directories for comparisons and check package inventories
before attributing a vulnerability delta to a correction. Each normal invocation
acquires fresh DBs, so compare recorded DB dates/digests as well. For a controlled
same-snapshot historical comparison, retain/freeze both reports explicitly as
evidence, never label their replay a passing current CI scan.

The published-image workflow audits the image actually published. A successful scan of a
corrected CI build does not update `latest`; release publication is a separate
existing workflow. Old published revisions or changed package/scope cannot reuse
the current Trixie exceptions.
