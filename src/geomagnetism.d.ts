declare module 'geomagnetism' {
  const geomagnetism: { model(date?: Date, options?: { allowOutOfBoundsModel?: boolean }): { point(at: [lat: number, lon: number]): { decl: number } } };
  export default geomagnetism;
}
