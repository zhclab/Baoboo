// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
export declare function allowedPath(rel: string, extra?: string[]): boolean;
export declare function extraAllowed(root: string): string[];
export declare function worktreeRoot(from?: string): string;
export declare function snapshotTree(root: string, skip?: string[]): Set<string>;
export declare function diffTree(before: Set<string>, after: Set<string>): string[];
export declare function packageDirs(root: string): string[];
export declare function leakMessage(label: string, added: string[]): string;
