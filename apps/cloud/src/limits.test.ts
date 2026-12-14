import { describe, expect, it } from "vitest";
import { ceilingFor, clampLimits, CLOUD_CEILING } from "./limits.js";

describe("the ceiling on this machine", () => {
  it("keeps a run within the machine's CPUs and its memory after what the host needs", () => {
    // A droplet with 2 vCPU and 4 GB reports a little under 4 GB.
    const small = ceilingFor({ cpus: 2, memoryMb: 3936 });
    expect(small).toMatchObject({ cpus: 2, memoryMb: 2400, tmpMb: 600, diskMb: CLOUD_CEILING.diskMb });
    expect(clampLimits({ cpus: 2, memoryMb: 4096, tmpMb: 1024 }, small)).toMatchObject({ cpus: 2, memoryMb: 2400, tmpMb: 600 });
    // What a run gets when nothing is asked does not change.
    expect(clampLimits({}, small)).toMatchObject({ cpus: 1, memoryMb: 1024, tmpMb: 256 });
    // A large machine keeps the operator's ceiling.
    expect(ceilingFor({ cpus: 8, memoryMb: 16_000 })).toMatchObject({ cpus: 2, memoryMb: 4096, tmpMb: 1024 });
    expect(ceilingFor({ cpus: 1, memoryMb: 1024 }).memoryMb).toBe(128);
  });
});
