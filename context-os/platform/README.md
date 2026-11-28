# Context OS platform

Context OS boots Omarchy into a workspace of durable contexts. A context owns its records, approvals, generated capabilities, saved views, photos and worker history. The desktop can start empty. Studio hours and Wedding weekend are ordinary sample packs in [the examples directory](../examples).

## Global prompt desktop preview

The development branch opens an OS-wide command bar with **What would you like to do?** Press **Super + Shift + Space** from any app, type a prompt and press Enter. Discovery searches all saved, nonempty workspaces independently of the focused app. Exact source names and categorical mentions narrow the metadata; the local model extracts required fields and topic qualifiers. Deterministic checks retain only sources meeting those requirements. Several matches produce a source chooser, and missing data produces an explanation. No worker starts for an unresolved choice.

The prototype searches workspace names, record schemas and up to five categorical values per field. It does not crawl the filesystem, ingest email, join multiple workspaces or generate arbitrary executable applications. Small-model routing can still miss unfamiliar phrasing. The catalog is bounded; naming a workspace is available when the catalog is too large. **Files & history** opens source management.

A new launch prompt authorizes one validated, read-only data program against the discovered source revision. The route expires after ten minutes, rejects sources outside its candidates, checks the source revision before execution, and creates at most one task. It records the generated hash and projected fields in a scoped grant, then opens the resulting app window automatically. New launches start from the full record set; they do not inherit filters from the previous app. The explicit review path remains available in the editor, and image fitting still requires approval.

The launcher shows live worker events from the provider: creation, readiness, computation and deletion. Mola deletion is verified with a subsequent absent-machine response. The offline QEMU provider reports process exit and temporary-directory cleanup. A saved app carries the worker identity, resources, projected fields and timestamped lifecycle receipt. The computation VM is transient; the app window, saved result and context remain on the durable state volume. These changes are a source/live preview; the existing 0.3.0 release assets have not been replaced.

## Desktop apps

The GTK launcher is a native desktop process. Open it with the Context OS panel entry or Super + Shift + Space. Describe an app in the global bar; choose a source only if discovery is ambiguous. A completed capability opens automatically in its own Chromium app-mode window, without browser navigation. Hyprland owns the windows and creates a named workspace for each context.

Each app URL is scoped to both its context and capability hash. Its saved result remains visible when another capability runs. Context records and saved choices are shared within that context; an event stream updates the launcher and open windows after committed changes. The desktop session on the state disk remembers which apps to restore when returning to a context. Reopening an already open app focuses its existing window.

Use **Open context data** to edit records, upload photos, manage capabilities or inspect history through the context editor. Generated apps currently use the bounded data-program renderer; registered photo fitting opens a dedicated tool window. This is a desktop integration of the context platform, not arbitrary application-code generation.

## What runs in the guest

| Component | Integration |
| --- | --- |
| Context lifecycle and interface | The SairiOS ContextService owns creation, intentions, UI validation, crystallization and instantiation. Its React SairiUIRenderer renders validated table and list documents. The Context OS shell adds a gallery of context-owned photos. [Pinned SairiOS source](https://github.com/DemocracyEarth/sairi-os/tree/fb56c696973d1fb2ec5cc30279e4e5b462828f97) |
| Synthesis and registry | LLM OS's OpenAI-compatible provider calls the guest's local Qwen model. Its content-addressed registry publishes and reopens generated programs. The build adds a request deadline and structured response format to the pinned provider. Context OS verifies the full SHA-256 and context membership on lookup. [Pinned LLM OS source](https://github.com/DayZAnder/llm-os/tree/8e5ebe969c2f425740ea51ccae0385171979bde8) |
| Scheduler and permissions | One SQLite database on the state volume owns contexts, row revisions, one-use grants, task status, results and active views. Model plans have typed fields, equality predicates, sorting, group/count/sum operations and presentation. The owner reviews a plan before a worker receives its minimal field projection. Cancelled and stale tasks cannot replace the current view. |
| Worker providers | The default provider boots a temporary Linux kernel and initramfs with a static projection binary, one vCPU, 256 MiB RAM and no NIC or writable disk. With a private Mola bridge credential, the same scheduler gives the same program to a freshly booted Mola machine. The bridge checks readiness, transfers only the projection, runs a fixed binary, collects the output and deletes the machine before acknowledging success. [Pinned Mola source](https://github.com/obaid/mola-core/tree/e5ca2d24d9fef004d5c34136f8158c48c5ff9636) |
| Photo fitting | The optional photo-fit manifest declares its inputs, choices and approval text. The shell renders those fields from the catalog. The image adapter sends two selected photos to the local FASHN runtime after approval, then writes a generated image to the originating context. The image model uses the guest's CPU. |

The single-user context service binds to guest loopback. Public sample media is copied into the importing context. The separate registry volume path is on the same state disk as SQLite. It stores generated program content and lineage. Scope checks and grants live in SQLite. The kernel and desktop image can be replaced while the state volume stays attached.

## Run the platform without a sample

1. Choose **New context**, name it and choose **Add records**.
2. Paste an array of records. For example, use `[{"team":"Design","hours":4,"status":"open"},{"team":"Design","hours":3,"status":"open"},{"team":"Design","hours":9,"status":"closed"}]`.
3. Ask for **Sum hours by team for open status records and sort by total descending**. Review the generated operation in **Activity**, choose **Approve once**, and open the saved view. The result is Design, 7.
4. **Capabilities → Run again** reuses the stored program. Each execution asks for a fresh grant. **Save as template** retains the transform and field names. When starting a new context from a template, supply fresh filter values and records.

## Optional capabilities

Sample packs can enable a system capability by identifier. In a blank context, use **Capabilities → Add to context** to enable one explicitly. The same form renderer handles photo inputs, enumerated choices and text fields. A newly created context has an empty capability registry. [Photo-fitting contract](../capabilities/photo-fit.json) · [Outfit sample pack](../examples/outfit-comparison.json)

## Outfit demonstration

Load **Wedding weekend** from the context map. Ask for **Show jacket, shoes and asset for black shoes in a gallery**. Approve and open the result. Mark two looks **pinned**. Ask for **Show only pinned records in a gallery including jacket, shoes and asset**. The inputs and saved views belong to this context. For virtual try-on, go to **Photos**, select a person and a garment, name the result and approve the fitting in **Activity**. The CPU fitting takes several minutes. Uploaded photos should be JPEG and under 2 MB.

## Build from source

Use a disposable x86-64 Linux machine. The build uses Bash, git, curl, Go (tested with 1.24), GNU cpio, static BusyBox, gzip, xz, Python 3 and the native image dependencies in [the image guide](../README.md). The build helper checks out exact upstream commits and verifies the pinned Node.js archive digest. Run these commands from the fork's `context-os` directory.

```bash
platform/build/prepare-sources "$PWD/build-tools"
platform/build/bundle "$PWD/build-tools" "$PWD/platform-bundle"
sudo bin/make-image /path/to/stock.qcow2 /path/to/compute.squashfs "$PWD/release" "$PWD/platform-bundle"
```

The default image recipe installs both native packages into the mounted stock guest and produces a standalone QCOW2. The alternate update recipe reads the verified 0.1.0 base, installs the same platform package, and produces the smaller QCOW2 layer published with 0.3.0.

```bash
sudo platform/build/make-overlay /path/to/context-os-0.1.0-x86_64.qcow2 "$PWD/platform-bundle" "$PWD/update"
```

## Use the private Mola provider

The released guest includes the adapter and self-contained offline worker. Set up Mola separately on a Linux KVM host to enable the Mola backend. Its engine and its operator token stay on that machine. The host build uses the pinned Mola Go daemon, Ubuntu Noble, a virtio kernel and the Context OS projection binary. This supplies an x86-64 worker image for the tested EC2 hardware.

```bash
git clone https://github.com/obaid/mola-core.git mola
git -C mola checkout --detach e5ca2d24d9fef004d5c34136f8158c48c5ff9636
(cd mola && npm ci)
sudo env GO="$(command -v go)" platform/build/prepare-mola-worker "$PWD/mola" "$PWD/mola-worker"
platform/build/start-mola-provider "$PWD/mola" "$PWD/mola-worker" "$PWD/mola-state"
```

In a second terminal on that host, run the launcher with the private bridge credential. The launcher uses socat for a single guest-to-host destination. The worker operator token stays in Mola's private state. This single-owner prototype gives a trusted local desktop user access to their own contexts.

```bash
CONTEXT_MOLA_KEY_FILE="$PWD/mola-state/context-bridge-key" bin/run-vm /path/to/context-os-0.3.0-x86_64.qcow2 /path/to/my-instance
```

The provider needs QEMU/KVM, Node, a working Mola Python environment, SSH, socat and enough host RAM for its workers. The worker image builder also needs mmdebstrap, Ubuntu archive keys, e2fsprogs, mount utilities and Go. Mola's engine and guest artifacts are installed privately from its upstream project. [Mola license](https://github.com/obaid/mola-core/blob/e5ca2d24d9fef004d5c34136f8158c48c5ff9636/LICENSE.md)

## Desktop verification

The 0.3.0 desktop was tested on the remote Omarchy VM and on a new instance with an empty state volume. The recorded walkthrough creates a sample wardrobe context, generates a three-look comparison, saves two pins, generates a second two-look app, closes both windows, opens a work-context app, and returns to the wardrobe. The original view is unchanged when the second view is saved. Hyprland reports separate app process IDs and one workspace per context. Reopening an existing app focuses the same process. Both the panel entry and Super + Shift + Space open the native launcher.

The release image installs context-os 0.1.0-2 and context-os-platform 0.3.0-1. The native launcher and panel entry appear on a fresh boot. The app windows use Chromium app mode and the bounded capability renderer. They are separate OS windows, with the OS managing context selection and lifecycle.

## Acceptance

The acceptance script exercises the ordinary desktop API with synthetic work records. It checks delayed approval, aggregation, disposable execution, template isolation, changed inputs, cancellation and stale approvals. The resume phase checks a previously saved capability after restarting the guest. Run the same suite with either worker provider.

```bash
python3 platform/tests/acceptance.py --evidence /tmp/context-qa.json
python3 platform/tests/acceptance.py --resume --evidence /tmp/context-qa.json
```

This release implements bounded data programs and local photo fitting. Open-ended program synthesis, email ingestion, general-purpose research agents, multi-user isolation and unattended scheduling are future work. The existing 0.1 state file can be attached to a 0.2 guest. Its contexts, records, choices, active wardrobe result and fitting images are imported on first open. Earlier revisions and run logs are retained in their original tables.

Run the focused prompt-path checks with `python3 platform/tests/acceptance.py --prompt --evidence /tmp/context-prompt-qa.json`.

Run the focused discovery checks with `python3 platform/tests/acceptance.py --discovery --evidence /tmp/context-discovery-qa.json`. They cover semantic source matching, ambiguity, missing data, route binding/idempotency, stale-source rejection and a saved result with verified worker cleanup.
