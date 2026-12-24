declare module 'nexrad-level-2-data' {
  interface Moment { gate_count: number; first_gate: number; gate_size: number; moment_data: (number | null)[] }
  interface Radial {
    azimuth: number; elevation_angle: number; julian_date: number; mseconds: number;
    volume: { latitude: number; longitude: number; elevation: number; feedhorn_height: number };
    reflect?: Moment;
    /** Correlation coefficient: near 1 for rain, much lower for birds, insects and ground clutter. */
    rho?: Moment;
  }
  interface Cut { elevation_angle: number; waveform_type: number; super_res_control: { super_res: { halfDegreeAzimuth: boolean } } }
  export default class Level2Radar {
    constructor(file: Uint8Array, options?: { logger?: unknown });
    vcp?: { record: { elevations: (Cut | null)[] } };
    listElevations(): number[];
    setElevation(n: number): void;
    getHeader(): Radial[];
  }
}
