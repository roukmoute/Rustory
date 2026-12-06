import { beforeEach, describe, expect, it } from "vitest";

import { useDropShell } from "./drop-shell-store";

describe("drop shell store", () => {
  beforeEach(() => {
    useDropShell.setState({
      hoverActive: false,
      pendingSignal: false,
      deviceTarget: null,
      dropBoundForDevice: false,
    });
  });

  it("starts with no hover and no pending signal", () => {
    expect(useDropShell.getState().hoverActive).toBe(false);
    expect(useDropShell.getState().pendingSignal).toBe(false);
  });

  it("raiseHover()/clearHover() drive the hover flag", () => {
    useDropShell.getState().raiseHover();
    expect(useDropShell.getState().hoverActive).toBe(true);
    useDropShell.getState().clearHover();
    expect(useDropShell.getState().hoverActive).toBe(false);
  });

  it("clearHover() is idempotent (hover-ended arrives on Leave AND Drop)", () => {
    useDropShell.getState().raiseHover();
    useDropShell.getState().clearHover();
    useDropShell.getState().clearHover();
    expect(useDropShell.getState().hoverActive).toBe(false);
  });

  it("raiseSignal() marks a signal pending and clearSignal() consumes it", () => {
    useDropShell.getState().raiseSignal();
    expect(useDropShell.getState().pendingSignal).toBe(true);
    useDropShell.getState().clearSignal();
    expect(useDropShell.getState().pendingSignal).toBe(false);
  });

  it("raiseSignal() is idempotent while unconsumed (a boolean, never a queue)", () => {
    useDropShell.getState().raiseSignal();
    useDropShell.getState().raiseSignal();
    expect(useDropShell.getState().pendingSignal).toBe(true);
    useDropShell.getState().clearSignal();
    expect(useDropShell.getState().pendingSignal).toBe(false);
  });

  it("starts with drops bound for the library", () => {
    expect(useDropShell.getState().deviceTarget).toBeNull();
    expect(useDropShell.getState().dropBoundForDevice).toBe(false);
  });

  it("setDeviceTarget() says where a dropped pack archive is bound, and takes it back", () => {
    useDropShell.getState().setDeviceTarget("lunii");
    expect(useDropShell.getState().deviceTarget).toBe("lunii");
    // Saying it binds no drop by itself: only a drop signal does.
    expect(useDropShell.getState().dropBoundForDevice).toBe(false);
    useDropShell.getState().setDeviceTarget(null);
    expect(useDropShell.getState().deviceTarget).toBeNull();
  });

  it("raiseSignal() freezes where ITS drop is bound, whatever the target becomes afterwards", () => {
    useDropShell.getState().setDeviceTarget("other");
    useDropShell.getState().raiseSignal();
    expect(useDropShell.getState().dropBoundForDevice).toBe(true);
    // The device's screen goes away while the files are read: the drop
    // that was made in front of it is still bound for the device.
    useDropShell.getState().setDeviceTarget(null);
    useDropShell.getState().clearSignal();
    expect(useDropShell.getState().dropBoundForDevice).toBe(true);

    // The next drop is made in front of the library: the latest wins.
    useDropShell.getState().raiseSignal();
    expect(useDropShell.getState().dropBoundForDevice).toBe(false);
  });

  it("the hover flag and the signal are independent axes", () => {
    useDropShell.getState().raiseHover();
    useDropShell.getState().raiseSignal();
    useDropShell.getState().clearHover();
    expect(useDropShell.getState().pendingSignal).toBe(true);
    expect(useDropShell.getState().hoverActive).toBe(false);
  });
});
