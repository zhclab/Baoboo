// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export declare const SYSTEM_DIRS: string[];
export declare const NODE_TOOLS: string[];
export declare function findOnPath(
  name: string,
  searchPath: string | undefined,
): string | undefined;
export declare function baobooOnPath(searchPath: string): string;
export declare class HostPathRefused extends Error {}
export interface RealBaobooCheck {
  realHome?: string;
  accountHome?: string;
  env?: Record<string, string | undefined>;
  fromPath?: string;
  npmRoots?: string[];
  places?: string[];
}
export declare const REAL_CLI_PLACES: (home: string) => string[];
export declare const REAL_DATA_PLACES: (
  home: string,
  env?: Record<string, string | undefined>,
) => string[];
export declare const SCRATCH_HOME_MARK: string;
export declare function npmGlobalRoots(
  fromPath?: string,
  home?: string,
  env?: Record<string, string | undefined>,
): string[];
export declare function realBaobooRoutes(o?: RealBaobooCheck): string[];
export declare function refuseRealBaoboo(o?: RealBaobooCheck): void;
export declare function hostBaobooHome(scratch: string): string;
export declare function hostOnlyPath(
  binDir: string,
  hosts?: string[],
  fromPath?: string,
  realCheck?: RealBaobooCheck,
): string;
export declare function maskTokens(text: string, tokens: string[]): string;
export declare function maskHoldFrom(text: string, tokens: string[]): number;
export declare function maskStream(tokens: string[]): { push(d: string): string; end(): string };
