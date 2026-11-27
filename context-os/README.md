# Context OS

The [public release](https://github.com/siddharthvader/omarchy/releases/tag/context-os-v0.1.0) includes the bootable image, native Arch package and launch scripts.

Context OS 0.1.0 is a single-user, bootable x86-64 desktop based on Omarchy 4.5.0. Its first workspace, **Wedding weekend**, opens automatically. The reference wardrobe, local Qwen planner, disposable Linux workers and FASHN CPU fitting engine are in the disk image. The demo works offline.

## Boot a new VM

Use an x86-64 Linux virtualization host with KVM, UEFI firmware, QEMU, curl, OpenSSL, OpenSSH client, util-linux and e2fsprogs. The reference configuration uses 6 vCPUs and 14 GiB guest RAM. Keep the image at a stable path once you create instances. The launcher keeps each VM's changes in its own directory. Allocate about 14 GiB of free storage for the release download, assembly and a new instance. The guest sees a sparse 40 GiB system disk.

On your **remote Linux VM host**, from this directory in the public fork:

```bash
./bin/fetch-image "$PWD/context-os-0.1.0-x86_64.qcow2"
./bin/run-vm "$PWD/context-os-0.1.0-x86_64.qcow2" "$PWD/wedding-demo"
```

The launcher keeps running in the foreground. The desktop is on the host's loopback VNC port 5904. Forward it over SSH and connect a VNC viewer to that port. Set `VNC_DISPLAY` and `SSH_PORT` to unused values for simultaneous VMs. Run the same command with the same directory to resume. Choose a new directory for a fresh workspace.

The VM logs in to the desktop automatically. The launcher stores the unique console password in `wedding-demo/console-password` and guest SSH key in `wedding-demo/access`, both private to the host user. Guest SSH is available on host loopback port 2224. For example:

```bash
ssh -o IdentitiesOnly=yes -i wedding-demo/access -p 2224 omarchy@127.0.0.1
```

Other x86-64 hypervisors can import the assembled QCOW2 with UEFI, a virtio system disk and a compatible desktop graphics device. QEMU/KVM is the verified configuration. On a bare import, state lives on the system disk. The included launcher provisions a separate ext4 disk labeled `CONTEXTDATA` to keep the context database across system-disk replacements. Its user-mode network permits the host SSH forward and blocks guest internet access.

## Run the outfit demo

1. Select **Try on the jackets**. The local model plans a gallery and a fresh worker selects from six prepared synthetic reference photos.
2. Pin **Olive twill** and **Midnight wool**, then select **Compare shoes for my pins**. Each chosen jacket gets black and cognac shoe options. Save a favorite or restore the previous view.
3. Open **Photo fitting**, leave the two sample photos selected or choose your own, and select **Render fitting**. FASHN renders a new image inside the guest. CPU rendering takes several minutes. **Inspect result** shows the inputs and the generated image together.
4. Reboot the VM. Its context, pins, favorite, saved views and generated image persist.

**Super + Shift + Space** reopens the desktop shell. Requests to shape the workspace run against a bounded set of supported layouts and actions. A blank notes context is also available from the plus button.

## Build from Omarchy

The public upstream commit is `ac2690cd7be4f47e4a255f5e2e78d904d436b068` (tag `v4.5.0`). The image builder verifies the stock image SHA-256 before mounting a disposable overlay. It builds and installs the Arch package in the target filesystem, adds the standalone compute runtime, and flattens the result into one QCOW2. No live desktop snapshot is used. The fork preserves the upstream Git history.

On a disposable x86-64 Ubuntu 24.04 build host, allow roughly 55 GiB free for a clean build. Install mmdebstrap, ubuntu-keyring, squashfs-tools, python3.12-venv, git, curl, rsync, busybox-static, cpio, file, btrfs-progs, qemu-utils, qemu-system-x86 and the matching host kernel with NBD and Btrfs modules. Root is needed to prepare the runtime and assemble the image. This is an image recipe for the pinned release. OS package mirrors can change between builds.

```bash
curl -fL https://nightly.omarchy.org/stable/4.5.0/509/omarchy-4.5.0.qcow2 -o stock.qcow2
./models/fetch "$PWD/model-cache"
sudo ./bin/make-compute "$PWD/model-cache" "$PWD/minbase" "$PWD/compute.squashfs"
sudo ./bin/make-image "$PWD/stock.qcow2" "$PWD/compute.squashfs" "$PWD/release"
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
