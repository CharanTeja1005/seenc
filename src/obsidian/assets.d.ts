// The build turns these files into data: addresses inside main.js, because the
// installer only downloads main.js and manifest.json.
declare module "*.png" {
  const url: string;
  export default url;
}
declare module "*.webp" {
  const url: string;
  export default url;
}
