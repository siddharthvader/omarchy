-- Context OS keeps apps under the real Hyprland window manager.
o.window({ class = "org.contextos.Desktop", title = "^Context OS$" }, { float = true, pin = true, idle_inhibit = "always", size = { 780, 540 }, center = true })
o.window("chrome-127[.]0[.]0[.]1__-Default", { float = false, idle_inhibit = "always" })

o.rebind("SUPER + SHIFT + SPACE", "Context OS launcher", "/usr/bin/context-os-shell")
