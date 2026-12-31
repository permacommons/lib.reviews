import chalk from 'chalk';
import debug from '../../util/debug.ts';

export const logNotice = (notice: string) => {
  debug.tests(chalk.dim(notice));
};

export const logOK = (notice: string) => {
  debug.tests(`${chalk.green('✔')} ${notice}`);
};
