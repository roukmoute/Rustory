import { create } from "zustand";

/**
 * Minimal, UI-continuity-only relay of the drop signals. This is NEVER the
 * intent truth (the intent lives Rust-side and its verdict is pulled
 * through `analyzeDropRequest`) — it only carries two booleans from the
 * module-level bootstrap to their consumers: `hoverActive` (a drag hovers
 * the window → the decorative overlay renders) and `pendingSignal` (a drop
 * produced an intent → the library route consumes it and pulls the
 * verdict). No payload, no path, no domain state; no persistence (a fresh
 * launch never restores a stale signal), per the architecture Zustand
 * contract.
 *
 * One more thing travels the OTHER way: `deviceTarget`, raised by the
 * library route while the device's screen is in view with a device that
 * receives packs — a pack archive dropped then is bound for the device.
 * The overlay says so. Each drop signal then FREEZES where its drop is
 * bound (`dropBoundForDevice`): the bootstrap leaves the app on the
 * device's screen for such a drop, and the route reads the same answer
 * when the verdict of that drop arrives — whatever the screen became
 * meanwhile.
 */
export type DropDeviceTarget = "lunii" | "other";

export interface DropShellState {
  /** True while a drag carrying paths hovers the window. */
  hoverActive: boolean;
  /** The device a dropped pack archive is bound for, by its family — or
   *  `null`: a drop lands in the library. It words the overlay and keeps
   *  the app on the device's screen; what is done with the dropped files
   *  is decided by the library route alone. */
  deviceTarget: DropDeviceTarget | null;
  /** Say where a dropped pack archive is bound (library route side). */
  setDeviceTarget: (target: DropDeviceTarget | null) => void;
  /** True while a drop signal is waiting for the library route to consume it. */
  pendingSignal: boolean;
  /** Where the LATEST drop signal's drop is bound: the device (`true`) or
   *  the library. Frozen from `deviceTarget` as the signal is raised — the
   *  screen the user had in front of them when they dropped. The latest
   *  signal wins, as the latest drop does Rust-side. */
  dropBoundForDevice: boolean;
  /** Raise the hover flag (bootstrap side — outside the React lifecycle). */
  raiseHover: () => void;
  /** Clear the hover flag (drag left, drop landed, or intent signaled). */
  clearHover: () => void;
  /** Raise the drop signal (bootstrap side). */
  raiseSignal: () => void;
  /** Consume the drop signal (library side, before pulling the verdict). */
  clearSignal: () => void;
}

export const useDropShell = create<DropShellState>((set) => ({
  hoverActive: false,
  deviceTarget: null,
  setDeviceTarget: (target) => set({ deviceTarget: target }),
  pendingSignal: false,
  dropBoundForDevice: false,
  raiseHover: () => set({ hoverActive: true }),
  clearHover: () => set({ hoverActive: false }),
  raiseSignal: () =>
    set((state) => ({
      pendingSignal: true,
      dropBoundForDevice: state.deviceTarget !== null,
    })),
  clearSignal: () => set({ pendingSignal: false }),
}));
