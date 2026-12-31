declare module 'jsonfile' {
  /** Subset of the jsonfile API used to load locale data. */
  interface JsonFile {
    readFileSync<T = unknown>(file: string): T;
  }

  const jsonfile: JsonFile;
  export default jsonfile;
}
