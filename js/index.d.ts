declare class Fuse<T> {
  options: Required<Fuse.IFuseOptions<T>>
  readonly size: number

  static version: string
  static config: Readonly<Fuse.IFuseOptions<unknown>>
  static use: (...plugins: unknown[]) => void
  static match(
    pattern: string,
    text: string,
    options?: Fuse.IFuseOptions<unknown>,
  ): Fuse.SearchResult
  static parseQuery(query: Fuse.Expression): Record<string, unknown>

  static createIndex<T>(
    keys: ReadonlyArray<Fuse.FuseOptionKey<T>>,
    list: readonly T[],
    options?: { getFn?: Fuse.FuseGetFunction<T> },
  ): Fuse.QuickFuseIndex

  static parseIndex<T = unknown>(
    data: Fuse.SerializedIndex | Fuse.FuseSerializedIndex,
    options?: { getFn?: Fuse.FuseGetFunction<T> },
  ): Fuse.QuickFuseIndex

  constructor(
    docs: readonly T[],
    options?: Fuse.IFuseOptions<T>,
    index?: Fuse.QuickFuseIndex,
  )

  search<R = T>(
    pattern: string | Fuse.Expression,
    options?: Fuse.FuseSearchOptions,
  ): Fuse.FuseResult<R>[]

  searchAsync<R = T>(
    pattern: string | Fuse.Expression,
    options?: Fuse.FuseSearchOptions,
  ): Promise<Fuse.FuseResult<R>[]>

  searchBatch<R = T>(
    patterns: readonly string[],
    options?: Fuse.FuseSearchOptions,
  ): Fuse.FuseResult<R>[][]

  searchBatchAsync<R = T>(
    patterns: readonly string[],
    options?: Fuse.FuseSearchOptions,
  ): Promise<Fuse.FuseResult<R>[][]>

  setCollection(docs: readonly T[], index?: Fuse.QuickFuseIndex): void
  getIndex(): Fuse.QuickFuseIndex
  add(doc: T): void
  remove(predicate: (doc: T, idx: number) => boolean): T[]
  removeAt(index: number): T | undefined
}

declare namespace Fuse {
  type RangeTuple = [number, number]

  interface SearchResult {
    isMatch: boolean
    score: number
    indices: readonly RangeTuple[]
  }

  type FuseOptionKeyObject<T = unknown> = {
    name: string | string[]
    weight?: number
    getFn?: FuseGetFunction<T>
  }

  type FuseOptionKey<T = unknown> = FuseOptionKeyObject<T> | string | string[]

  type FuseGetFunction<T = unknown> = (
    obj: T,
    path: string | string[],
  ) => string | string[] | number | boolean | null | undefined | ReadonlyArray<string | number | boolean>

  type FuseTokenizeFunction = (text: string) => string[]

  interface FuseSortFunctionItem {
    idx: number
    refIndex: number
    item: unknown
    score: number
    matches?: readonly FuseResultMatch[]
  }

  type FuseSortFunction = (a: FuseSortFunctionItem, b: FuseSortFunctionItem) => number

  interface FuseSearchOptions {
    limit?: number
  }

  interface IFuseOptions<T = unknown> {
    isCaseSensitive?: boolean
    includeScore?: boolean
    includeMatches?: boolean
    minMatchCharLength?: number
    shouldSort?: boolean
    findAllMatches?: boolean
    keys?: ReadonlyArray<FuseOptionKey<T>>
    location?: number
    threshold?: number
    distance?: number
    useExtendedSearch?: boolean
    useTokenSearch?: boolean
    tokenize?: RegExp | FuseTokenizeFunction
    tokenMatch?: 'all' | 'any'
    ignoreLocation?: boolean
    ignoreFieldNorm?: boolean
    fieldNormWeight?: number
    ignoreDiacritics?: boolean
    sortFn?: FuseSortFunction
    getFn?: FuseGetFunction<T>
  }

  type Options<T = unknown> = IFuseOptions<T>

  interface FuseResultMatch {
    indices: readonly RangeTuple[]
    key?: string
    refIndex?: number
    value?: string
  }

  interface FuseResult<T> {
    item: T
    refIndex: number
    score?: number
    matches?: readonly FuseResultMatch[]
  }

  type Result<T> = FuseResult<T>

  type Expression =
    | string
    | { [key: string]: string }
    | { $path: string | string[]; $val: string }
    | { $and: Expression[] }
    | { $or: Expression[] }

  interface SerializedIndex {
    keys: Array<{ name: string; weight: number }>
    numKeys: number
    counts: number[]
    values: string[]
  }

  interface FuseSerializedIndex {
    keys: ReadonlyArray<{ id?: string; name?: string; path?: string[]; weight?: number }>
    records: ReadonlyArray<{ i: number; v?: string; n?: number; $?: Record<number, { v: string; n?: number } | Array<{ v: string; i?: number; n?: number }>> }>
  }

  class QuickFuseIndex {
    size(): number
    toJSON(): SerializedIndex
    serialize(): SerializedIndex
  }
}

export = Fuse
