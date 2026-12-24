declare module 'hbs-utils' {
  import type hbs from 'hbs';

  /** Options accepted when registering a directory of partials. */
  interface RegisterPartialsOptions {
    match?: RegExp | string;
    name?: (templateName: string) => string;
    precompile?: boolean;
  }

  /** Helpers bound to an `hbs` instance. */
  interface HbsUtils {
    registerPartials(
      directory: string,
      options?: RegisterPartialsOptions,
      done?: (error?: Error | null) => void
    ): void;
  }

  export default function hbsUtils(instance: typeof hbs): HbsUtils;
}
