# Context OS for Omarchy

Context OS 0.3 boots an x86-64 Omarchy desktop with a native Context OS launcher and panel entry. Approved generated apps open in independent desktop windows, grouped into a workspace for each context. Create a context, add records, describe a tool or view, inspect its plan and approve a disposable worker. Reopen the same view or run its saved capability on new records. [Architecture and demo walkthroughs](platform/README.md) · [0.3.0 release](https://github.com/siddharthvader/omarchy/releases/tag/context-os-v0.3.0)

## Boot a fresh VM

Use a remote x86-64 Linux host with KVM, QEMU, OVMF, curl, coreutils, OpenSSL, OpenSSH client, e2fsprogs and util-linux. Allow 24 GiB free to assemble the standalone image and create an instance. The default VM uses 6 vCPUs and 14 GiB RAM. The guest includes the local model, image fitting runtime and offline disposable worker.

From a checkout of this fork, run the following on the virtualization host. The assembler verifies the published base and platform layer, then flattens them into one independently bootable disk. Pass an existing 0.1.0 release image as the second argument to reuse that download.

```bash
cd context-os
platform/build/assemble-image "$PWD/context-os-0.3.0-x86_64.qcow2"
bin/run-vm "$PWD/context-os-0.3.0-x86_64.qcow2" "$PWD/instances/first"
```

Connect a VNC viewer through SSH to host loopback port 5904. SSH into the guest through host loopback port 2224 with the private key in the instance directory. **Super + Shift + Space** reopens Context OS. The **Context OS** panel entry opens the launcher from any app. Close an app with **Super + W**; selecting its context restores remembered apps and saved choices. User records, generated programs and uploaded photos live on the separate instance state disk. Keep the image and instance directory at stable paths while a VM is running.

**Wedding weekend** imports six synthetic photos into an ordinary context. **Studio hours** imports numeric work records. The same request, approval, worker and saved-view path serves both examples. [Walk through the examples](platform/README.md)

## Build from Omarchy

The public upstream commit is `ac2690cd7be4f47e4a255f5e2e78d904d436b068` (tag `v4.5.0`). The image builder verifies the stock image SHA-256 before mounting a disposable overlay. It builds and installs the Arch package in the target filesystem, adds the standalone compute runtime, and flattens the result into one QCOW2. No live desktop snapshot is used. The fork preserves the upstream Git history.

First build the platform bundle following the [pinned-source recipe](platform/README.md#build-from-source). On a disposable x86-64 Ubuntu 24.04 build host, allow roughly 55 GiB free for a clean build. Install mmdebstrap, ubuntu-keyring, squashfs-tools, python3.12-venv, git, curl, rsync, busybox-static, cpio, file, btrfs-progs, qemu-utils, qemu-system-x86 and the matching host kernel with NBD and Btrfs modules. Root is needed to prepare the runtime and assemble the image. This is an image recipe for the pinned release. OS package mirrors can change between builds.

```bash
curl -fL https://nightly.omarchy.org/stable/4.5.0/509/omarchy-4.5.0.qcow2 -o stock.qcow2
./models/fetch "$PWD/model-cache"
sudo ./bin/make-compute "$PWD/model-cache" "$PWD/minbase" "$PWD/compute.squashfs"
sudo ./bin/make-image "$PWD/stock.qcow2" "$PWD/compute.squashfs" "$PWD/release" "$PWD/platform-bundle"
```

The verified release uses the locked model files and CPU Python environment under `models/`. The worker embeds the builder's bootable x86-64 Linux kernel and static BusyBox. Set `WORKER_KERNEL` to provide another compatible kernel. A worker boots with no NIC and no persistent disk. It uses KVM when available in the guest and QEMU software emulation otherwise.

Runtime services and storage inside the guest:

| Component | Location |
| --- | --- |
| Context shell, API, SQLite | `127.0.0.1:8271`, `/var/lib/context-os/contexts.sqlite` |
| View and fitting broker | `127.0.0.1:8351` |
| Qwen2.5 3B / llama.cpp | `127.0.0.1:8352` |
| FASHN VTON v1.5 | `127.0.0.1:8353` |
| Read-only compute runtime | `/usr/lib/context-os/compute.squashfs`, mounted at `/opt/compute` |

The bundled Qwen and SegFormer-based parser models are licensed for non-commercial research and evaluation.

The sample photography provenance is in [asset-provenance.md](models/asset-provenance.md). Research and evaluation model terms and attribution accompany the release. [Model notices](NOTICE.txt) · [License texts](models/licenses)
