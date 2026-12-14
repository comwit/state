import type { Model } from '../model'
import type { SuspendStream } from './stream'

/**
 * Pass `id ?? keepPreviousKey` to .suspend() to keep reading this reader's last committed
 * key without starting a request. Before the first key, this returns the idle initial state.
 */
export const keepPreviousKey = Symbol('comwit-keep-previous-key')

export const RESOURCE_BRAND = Symbol('comwit-resource')
export const RESOURCE_LIFECYCLE = Symbol('comwit-resource-lifecycle')
export const RESOURCE_TYPE_OVERRIDE = Symbol('comwit-resource-type-override')
export const RESOURCE_SUSPEND_PREPARE = Symbol('comwit-resource-suspend-prepare')
export const RESOURCE_SUSPEND_COMMIT = Symbol('comwit-resource-suspend-commit')
export const RESOURCE_SUSPEND_RESTORE = Symbol('comwit-resource-suspend-restore')
export const RESOURCE_SUSPEND_STREAM = Symbol('comwit-resource-suspend-stream')
export const RESOURCE_SUSPEND_PLACEHOLDER = Symbol('comwit-resource-suspend-placeholder')
export const RESOURCE_HYDRATE = Symbol('comwit-resource-hydrate')
export const RESOURCE_ACTIVATE = Symbol('comwit-resource-activate')
/**
 * Marks a descriptor whose selectors expose `.load()` but not `.suspend()`. `local()` sets it:
 * suspending on a durable resource would skip its IndexedDB restore, so the selector throws.
 */
export const RESOURCE_LOAD_ONLY = Symbol('comwit-resource-load-only')

export type LoadOnlyResource = { readonly [RESOURCE_LOAD_ONLY]: true }

export type AsyncResult<T> = T | Promise<T> | AsyncIterable<T>

export type ResourceKind = 'single' | 'infinite' | 'realtime'

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'reconnecting'

export type ResourceDataLike = Record<string, unknown>

type ResourceResultShape<
  TState extends ResourceDataLike,
  TData = TState extends { data: infer T } ? T : never,
> = TState | ({ data: TData } & Partial<Omit<TState, 'data'>>) | undefined

export type PlaceholderData<TData, TArg = void> =
  TData | ((arg: TArg, previousData: TData) => TData)

/**
 * Reads another model's current snapshot from inside a `seed`.
 *
 * @experimental The recommended design keeps one model per resource, so a detail's seed source
 * normally lives in the same model as the detail; prefer `state` where that holds. `read` never
 * initializes, mounts or observes the model it is given: it returns `undefined` until something
 * else has registered that model in the provider. The value is the same read-only snapshot the
 * owning model's `state` is during render: no `.load()`, no fetch, no writes. Seeds are not
 * subscribed to it; they are evaluated from current snapshots when the key is read.
 */
export type QuerySeedRead = <T extends object>(model: Model<T>) => Readonly<T> | undefined

export type QuerySeedContext<TState = any> = {
  /**
   * The owning model's current state, read the way `computed()` reads it. During render this is
   * the read-only snapshot the selector renders from; never write to it. `query()` is declared
   * before its model exists, so the default is `any`; annotate the context parameter with
   * `QuerySeedContext<OwnState>` to type it.
   */
  state: TState
  /** @experimental Another model's current snapshot, or `undefined` while it is not registered. */
  read: QuerySeedRead
}

/**
 * Derives a key's partial value from the owning model, typically a list item that shares the
 * detail's identity. Return `null` or `undefined` when the model holds nothing for that key.
 */
export type QuerySeed<TArg, TSeed> = (
  arg: TArg,
  context: QuerySeedContext
) => TSeed | null | undefined

/** `TSeed` may only name fields of the full value, each with the full value's type. */
export type QuerySeedShape<TData, TSeed> = Partial<NonNullable<TData>> &
  Record<Exclude<keyof TSeed, keyof NonNullable<TData>>, never>

/** A seeded read: seed fields are present, detail-only fields are still optional. */
export type SeededData<TData, TSeed> = TSeed & Partial<Omit<NonNullable<TData>, keyof TSeed>>

/**
 * Query state discriminated on `isPartial`. While a key shows its seed, `data` is the seed with
 * detail-only fields optional; a full result (fetched, `.set()`, hydrated or streamed) clears it.
 */
export type SeededSingleResourceState<TData, TSeed> =
  | (ResourceSingleState<TData> & { readonly isPartial: false })
  | (Omit<ResourceSingleState<TData>, 'data' | 'isLoading' | 'isSuccess' | 'isSlowLoading'> & {
      readonly isPartial: true
      data: SeededData<TData, TSeed>
      isLoading: false
      isSuccess: false
      readonly isSlowLoading: false
    })

/** The seed type a single query descriptor declares, or `never`. */
type ResourceSeed<T> = T extends { seed?: infer TSeedFn }
  ? TSeedFn extends (...args: never[]) => infer TResult
    ? NonNullable<TResult>
    : never
  : never

type SeedFlag<TSeed> = [TSeed] extends [never] ? unknown : { readonly isPartial: boolean }

export const RESOURCE_QUERY_OPTION_KEYS = new Set([
  'force',
  'placeholderData',
  'staleTime',
  'gcTime',
])

export type QueryDefaultOptions = {
  staleTime?: number
  gcTime?: number
  placeholderData?: PlaceholderData<unknown, unknown>
}

type ResourceDefaultOptions = QueryDefaultOptions

export type QueryQueryOptions<TData, TArg> = QueryDefaultOptions & {
  placeholderData?: PlaceholderData<TData, TArg>
  force?: boolean
}

export type ResourceSetOptions<TArg> = [TArg] extends [void] ? { arg?: TArg } : { arg: TArg }

export type ResourceQueryOptions<TData, TArg> = QueryQueryOptions<TData, TArg>

export type ResourceContext<TState> = {
  state: Readonly<TState>
}

export type ResourceBaseState<TData> = {
  data: TData
  isLoading: boolean
  isFetching: boolean
  isSuccess: boolean
  isError: boolean
  error: string | null
}

export type ResourceSingleState<TData> = ResourceBaseState<TData> & {
  /** Whether this query's initial loading interval reached its declared threshold. */
  readonly isSlowLoading: boolean
}

export type ResourceInfiniteState<TData> = ResourceSingleState<TData> & {
  cursor: string | null
  hasMore: boolean
}

export type ResourceRealtimeState<TData> = ResourceSingleState<TData> & {
  connectionStatus: ConnectionStatus
  isConnected: boolean
}

export type SubscribeCallbacks<TData> = {
  update: (updater: (prev: TData) => TData) => void
  set: (data: TData) => void
  refetch: () => void
  onStatus: (status: ConnectionStatus) => void
  onError: (error: unknown) => void
}

export type ResourceResult<TData> = ResourceResultShape<ResourceBaseState<TData>, TData>

export type Query<TData, TArg = void, TSeed = never> = SingleResourceDescriptor<
  TData,
  TArg,
  false,
  TSeed
>

export namespace Query {
  export type Single<TData, TArg = void, TSeed = never> = Query<TData, TArg, TSeed>
  export type Infinite<TData, TArg = void> = InfiniteResourceDescriptor<TData, TArg>
  /** @deprecated Use the selector-level `.suspend(arg)` method instead. */
  export type Suspense<TData, TArg = void> = SingleResourceDescriptor<TData, TArg, true>
  /** @deprecated Use the selector-level `.suspend(arg)` method instead. */
  export type SuspenseInfinite<TData, TArg = void> = InfiniteResourceDescriptor<TData, TArg, true>
  export type Realtime<TData, TArg = void> = RealtimeResourceDescriptor<TData, TArg>
}

export type QueryInfinite<TData, TArg = void> = InfiniteResourceDescriptor<TData, TArg>
export type QueryRealtime<TData, TArg = void> = RealtimeResourceDescriptor<TData, TArg>

export type SingleResourceLoadResult<TData> = TData | ResourceResult<TData>
export type InfiniteResourceLoadResult<TData> =
  | Omit<ResourceInfiniteState<TData>, 'isSlowLoading'>
  | ({ data: TData } & Partial<Omit<ResourceInfiniteState<TData>, 'data' | 'isSlowLoading'>>)

export type BaseResourceDescriptor<TState extends ResourceDataLike, TArg, TResult> = {
  [RESOURCE_BRAND]: true
  kind: ResourceKind
  /** @deprecated Use the selector-level `.suspend(arg)` method instead. */
  suspense?: boolean
  streamBatchInterval?: number
  /** Declaration-only initial loading threshold. Never a provider or call override. */
  slowLoadingMs?: number
  initialState: TState
  options: Omit<
    ResourceQueryOptions<TState extends ResourceBaseState<infer TData> ? TData : never, unknown>,
    'force'
  >
  queryFn: (arg: TArg, context: ResourceContext<TState>) => AsyncResult<TResult>
  /** Optional stable cache-key serializer used by resource adapters. */
  serializeArg?: (arg: TArg) => string
  /** Selector method name. Ordinary queries expose `load`; adapters may override it. */
  selectorMethod?: string
  /** Provider-bound lifecycle adapters. Query itself does not know their implementation. */
  [RESOURCE_LIFECYCLE]?: ResourceLifecycleFactory[]
  enabled?: (state: any) => boolean
  dependsOn?: (state: any) => any
  refetchInterval?:
    | number
    | false
    | ((
        data: TState extends ResourceBaseState<infer TData> ? TData : never,
        error?: Error
      ) => number | false)
}

export type SingleResourceDescriptor<
  TData,
  TArg = void,
  TSuspense extends boolean = false,
  TSeed = never,
> = BaseResourceDescriptor<ResourceSingleState<TData>, TArg, SingleResourceLoadResult<TData>> &
  ResourceSingleState<TData> & {
    kind: 'single'
    __suspense?: TSuspense
    /** Declared partial value per key; see `SingleResourceBuilderOptions.seed`. */
    seed?: QuerySeed<TArg, TSeed>
  }

export type InfiniteResourceDescriptor<
  TData,
  TArg = void,
  TSuspense extends boolean = false,
> = BaseResourceDescriptor<ResourceInfiniteState<TData>, TArg, InfiniteResourceLoadResult<TData>> &
  ResourceInfiniteState<TData> & {
    kind: 'infinite'
    __suspense?: TSuspense
  }

export type RealtimeResourceDescriptor<TData, TArg = void> = BaseResourceDescriptor<
  ResourceRealtimeState<TData>,
  TArg,
  SingleResourceLoadResult<TData>
> &
  ResourceRealtimeState<TData> & {
    kind: 'realtime'
    subscribe: (callbacks: SubscribeCallbacks<TData>) => () => void
  }

export type AnyResourceDescriptor =
  | SingleResourceDescriptor<unknown, unknown>
  | InfiniteResourceDescriptor<unknown, unknown>
  | RealtimeResourceDescriptor<unknown, unknown>

export type ResourceDescriptorMap = Map<string, AnyResourceDescriptor>

interface ResourceSingleQueryController<TData, TArg> {
  query(arg: TArg, options?: ResourceQueryOptions<TData, TArg>): Promise<unknown>
  query(options?: ResourceQueryOptions<TData, TArg>): Promise<unknown>
  refetch(): Promise<unknown>
  set(next: unknown, options?: ResourceSetOptions<TArg>): unknown
}

interface ResourceInfiniteQueryController<TData, TArg> extends ResourceSingleQueryController<
  TData,
  TArg
> {
  nextFetch(arg?: TArg): Promise<unknown>
  previousFetch(arg: TArg, options?: ResourceQueryOptions<TData, TArg>): Promise<unknown>
  previousFetch(options?: ResourceQueryOptions<TData, TArg>): Promise<unknown>
}

interface ResourceRealtimeQueryController<TData, TArg> extends ResourceSingleQueryController<
  TData,
  TArg
> {
  unsubscribe(): void
}

export type BoundSingleResourceState<TData, TArg = unknown, TSeed = never> = ResourceSingleState<TData> &
  ResourceSingleQueryController<TData, TArg> &
  SeedFlag<TSeed>
export type BoundInfiniteResourceState<TData, TArg = unknown> = ResourceInfiniteState<TData> &
  ResourceInfiniteQueryController<TData, TArg>
export type BoundRealtimeResourceState<TData, TArg = unknown> = ResourceRealtimeState<TData> &
  ResourceRealtimeQueryController<TData, TArg>

type ResourceLoadController<TState, TArg> = [TArg] extends [void]
  ? { load(): TState }
  : undefined extends TArg
    ? {
        /**
         * Loads the key this component follows (the owner above it, else the active key) and
         * never chooses one for the page. With nothing active yet it loads the `undefined` key,
         * so `queryFn` must accept `undefined` (`(params) => api.list(params ?? { page: 1 })`).
         */
        load(): TState
        /** Owner: chooses the key for this page. */
        load(arg: TArg): TState
      }
    : { load(arg: TArg): TState }

type ResourceSuspendController<TState, TArg> = [TArg] extends [void]
  ? {
      /** Suspends during render until the query resolves; `queryFn` also runs on the server. */
      suspend(): TState
    }
  : undefined extends TArg
    ? {
        /** Suspends on the `undefined` key: `suspend` must know its key during render. */
        suspend(): TState
        /** Suspends during render until the query resolves; `queryFn` also runs on the server. */
        suspend(arg: TArg | typeof keepPreviousKey): TState
      }
    : {
        /** Suspends during render until the query resolves; `queryFn` also runs on the server. */
        suspend(arg: TArg | typeof keepPreviousKey): TState
      }

export type SelectableSingleResourceState<TData, TArg = void, TSeed = never> = [TSeed] extends [
  never,
]
  ? ResourceSingleState<TData> &
      ResourceLoadController<ResourceSingleState<TData>, TArg> &
      ResourceSuspendController<ResourceSingleState<TData>, TArg>
  : SeededSingleResourceState<TData, TSeed> &
      ResourceLoadController<SeededSingleResourceState<TData, TSeed>, TArg> &
      ResourceSuspendController<SeededSingleResourceState<TData, TSeed>, TArg>
export type SelectableInfiniteResourceState<TData, TArg = void> = ResourceInfiniteState<TData> &
  ResourceLoadController<ResourceInfiniteState<TData>, TArg> &
  ResourceSuspendController<ResourceInfiniteState<TData>, TArg>
/** `SelectableSingleResourceState` without `.suspend()`, for `LoadOnlyResource` descriptors. */
export type LoadableSingleResourceState<TData, TArg = void, TSeed = never> = [TSeed] extends [
  never,
]
  ? ResourceSingleState<TData> & ResourceLoadController<ResourceSingleState<TData>, TArg>
  : SeededSingleResourceState<TData, TSeed> &
      ResourceLoadController<SeededSingleResourceState<TData, TSeed>, TArg>
/** `SelectableInfiniteResourceState` without `.suspend()`, for `LoadOnlyResource` descriptors. */
export type LoadableInfiniteResourceState<TData, TArg = void> = ResourceInfiniteState<TData> &
  ResourceLoadController<ResourceInfiniteState<TData>, TArg>
export type SelectableRealtimeResourceState<TData, TArg = void> = ResourceRealtimeState<TData> &
  ResourceLoadController<ResourceRealtimeState<TData>, TArg>

type SuspenseSelectableSingleResourceState<TData, TArg = void> = Omit<
  SelectableSingleResourceState<TData, TArg>,
  'data' | 'load'
> & {
  data: NonNullable<TData>
  load: ResourceLoadController<
    Omit<ResourceSingleState<TData>, 'data'> & { data: NonNullable<TData> },
    TArg
  >['load']
}
type SuspenseSelectableInfiniteResourceState<TData, TArg = void> = Omit<
  SelectableInfiniteResourceState<TData, TArg>,
  'data' | 'load'
> & {
  data: NonNullable<TData>
  load: ResourceLoadController<
    Omit<ResourceInfiniteState<TData>, 'data'> & { data: NonNullable<TData> },
    TArg
  >['load']
}

type SuspenseSingleResourceState<TData, TArg = unknown> = Omit<
  BoundSingleResourceState<TData, TArg>,
  'data'
> & { data: NonNullable<TData> }
type SuspenseInfiniteResourceState<TData, TArg = unknown> = Omit<
  BoundInfiniteResourceState<TData, TArg>,
  'data'
> & { data: NonNullable<TData> }

/**
 * Recursively projects a model's state shape into the proxy-bound runtime
 * shape. Resource descriptors are replaced with their bound query controllers;
 * everything else passes through.
 *
 * `.snapshot()` is intentionally NOT injected at every nested level — adding
 * it via intersection (`T & { snapshot(): T }`) would make plain values
 * un-assignable to state fields (`this.model.user = userFromApi` would fail).
 * Nested proxies still expose `.snapshot()` at runtime via the proxy `get`
 * trap; at the type level, prefer the standalone `snapshot()` helper for
 * nested slices: `snapshot(state.filter)`.
 */
export type BoundResourceState<T> = T extends { [RESOURCE_TYPE_OVERRIDE]: { bound: infer TBound } }
  ? TBound
  : T extends RealtimeResourceDescriptor<infer TData, infer TArg>
    ? BoundRealtimeResourceState<TData, TArg>
    : T extends InfiniteResourceDescriptor<infer TData, infer TArg, infer TSuspense>
      ? TSuspense extends true
        ? SuspenseInfiniteResourceState<TData, TArg>
        : BoundInfiniteResourceState<TData, TArg>
      : T extends SingleResourceDescriptor<infer TData, infer TArg, infer TSuspense, unknown>
        ? TSuspense extends true
          ? SuspenseSingleResourceState<TData, TArg>
          : BoundSingleResourceState<TData, TArg, ResourceSeed<T>>
        : T extends ResourceRealtimeState<infer TData>
          ? BoundRealtimeResourceState<TData, unknown>
          : T extends ResourceInfiniteState<infer TData>
            ? BoundInfiniteResourceState<TData, unknown>
            : T extends ResourceSingleState<infer TData>
              ? BoundSingleResourceState<TData, unknown>
              : T extends (infer U)[]
                ? BoundResourceState<U>[]
                : T extends (...args: any[]) => any
                  ? T
                  : T extends object
                    ? { [K in keyof T]: BoundResourceState<T[K]> }
                    : T

/**
 * Projects model state into the React selector shape. Query resources expose
 * `.load(arg)`, which opts that selector into lifecycle-managed fetching while
 * returning the same query state flags and data shape.
 */
export type SelectableResourceState<T> = T extends {
  [RESOURCE_TYPE_OVERRIDE]: { selectable: infer TSelectable }
}
  ? TSelectable
  : T extends LoadOnlyResource
    ? T extends InfiniteResourceDescriptor<infer TData, infer TArg, boolean>
      ? LoadableInfiniteResourceState<TData, TArg>
      : T extends SingleResourceDescriptor<infer TData, infer TArg, boolean, unknown>
        ? LoadableSingleResourceState<TData, TArg, ResourceSeed<T>>
        : never
    : T extends RealtimeResourceDescriptor<infer TData, infer TArg>
      ? SelectableRealtimeResourceState<TData, TArg>
      : T extends InfiniteResourceDescriptor<infer TData, infer TArg, infer TSuspense>
        ? TSuspense extends true
          ? SuspenseSelectableInfiniteResourceState<TData, TArg>
          : SelectableInfiniteResourceState<TData, TArg>
        : T extends SingleResourceDescriptor<infer TData, infer TArg, infer TSuspense, unknown>
          ? TSuspense extends true
            ? SuspenseSelectableSingleResourceState<TData, TArg>
            : SelectableSingleResourceState<TData, TArg, ResourceSeed<T>>
          : T extends (infer U)[]
            ? SelectableResourceState<U>[]
            : T extends (...args: any[]) => any
              ? T
              : T extends object
                ? { [K in keyof T]: SelectableResourceState<T[K]> }
                : T

type QueryHydrationSeed<TData, TArg> = [TArg] extends [void]
  ? { data: TData; arg?: never }
  : { data: TData; arg: TArg }

type QueryHydrationNode<T> =
  T extends RealtimeResourceDescriptor<unknown, unknown>
    ? never
    : T extends { selectorMethod: 'restore' }
      ? never
      : T extends { [RESOURCE_TYPE_OVERRIDE]: unknown }
        ? never
        : T extends InfiniteResourceDescriptor<infer TData, infer TArg, boolean>
          ? QueryHydrationSeed<TData, TArg>
          : T extends SingleResourceDescriptor<infer TData, infer TArg, boolean, unknown>
            ? QueryHydrationSeed<TData, TArg>
            : T extends readonly unknown[]
              ? never
              : T extends (...args: any[]) => any
                ? never
                : T extends object
                  ? HydratableQueryKeys<T> extends never
                    ? never
                    : QueryHydrationEntries<T>
                  : never

type HydratableQueryKeys<T extends object> = {
  [K in keyof T]-?: QueryHydrationNode<T[K]> extends never ? never : K
}[keyof T]

/**
 * Resolved server query values accepted by a generated domain hook's
 * `hydrate()` initializer. Realtime and plain model fields are excluded.
 */
export type QueryHydrationEntries<T extends object> = {
  [K in HydratableQueryKeys<T>]?: QueryHydrationNode<T[K]>
} extends infer TEntries
  ? [HydratableQueryKeys<T>] extends [never]
    ? never
    : TEntries
  : never

export type DependentQueryOptions<TData> = {
  enabled?: (state: any) => boolean
  dependsOn?: (state: any) => any
  refetchInterval?: number | false | ((data: TData, error?: Error) => number | false)
}

type SlowLoadingOptions = {
  /** Initial loading threshold in milliseconds (0..2147483647). Omit to disable. */
  slowLoadingMs?: number
}

export type SingleResourceBuilderOptions<TData, TArg = void, TSeed = never> = SlowLoadingOptions & {
  initialData: TData
  /** @deprecated Use the selector-level `.suspend(arg)` method instead. */
  suspense?: boolean
  streamBatchInterval?: number
  queryFn: (
    arg: TArg,
    context: ResourceContext<ResourceSingleState<TData>>
  ) => AsyncResult<SingleResourceLoadResult<TData>>
  /**
   * Paint a key from a partial value the model already holds (a list item) and upgrade it with
   * `queryFn` after commit. Requires the third generic: `query<Detail, Arg, Seed>({ seed })`.
   * Runs during render, so it must be pure: read `state`, never write to it. While a key shows
   * its seed the result reports `isPartial: true`, `.suspend()` does not suspend, and `staleTime`
   * is ignored. A full result for the key always wins over its seed.
   */
  seed?: [TSeed] extends [never] ? never : QuerySeed<TArg, TSeed>
} & Omit<ResourceQueryOptions<TData, TArg>, 'force'> &
  DependentQueryOptions<TData>

export type InfiniteResourceBuilderOptions<TData, TArg = void> = SlowLoadingOptions & {
  initialData: TData
  /** @deprecated Use the selector-level `.suspend(arg)` method instead. */
  suspense?: boolean
  streamBatchInterval?: number
  queryFn: (
    arg: TArg,
    context: ResourceContext<ResourceInfiniteState<TData>>
  ) => AsyncResult<InfiniteResourceLoadResult<TData>>
} & Omit<ResourceQueryOptions<TData, TArg>, 'force'> &
  DependentQueryOptions<TData>

export type RealtimeResourceBuilderOptions<TData, TArg = void> = SlowLoadingOptions & {
  initialData: TData
  queryFn: (
    arg: TArg,
    context: ResourceContext<ResourceRealtimeState<TData>>
  ) => AsyncResult<SingleResourceLoadResult<TData>>
  subscribe: (callbacks: SubscribeCallbacks<TData>) => () => void
} & Omit<ResourceQueryOptions<TData, TArg>, 'force'>

export type ResourceFactory = {
  <TData, TArg = void>(
    opts: SingleResourceBuilderOptions<TData, TArg> & { suspense: true }
  ): SingleResourceDescriptor<TData, TArg, true>
  <TData, TArg = void, TSeed extends QuerySeedShape<TData, TSeed> = never>(
    opts: SingleResourceBuilderOptions<TData, TArg, TSeed>
  ): SingleResourceDescriptor<TData, TArg, false, TSeed>
  infinite: {
    <TData, TArg = void>(
      opts: InfiniteResourceBuilderOptions<TData, TArg> & { suspense: true }
    ): InfiniteResourceDescriptor<TData, TArg, true>
    <TData, TArg = void>(
      opts: InfiniteResourceBuilderOptions<TData, TArg>
    ): InfiniteResourceDescriptor<TData, TArg>
  }
  realtime: <TData, TArg = void>(
    opts: RealtimeResourceBuilderOptions<TData, TArg>
  ) => RealtimeResourceDescriptor<TData, TArg>
}

export type QueryMode = 'replace' | 'append' | 'restore'

export type QueryCacheKey = string

export type QueryCacheEntry = {
  key: QueryCacheKey
  arg: unknown
  hasQueried: boolean
  lastFetchedAt: number
  lastResult?: unknown
  cursorHistory: Array<string | null>
  state: ResourceDataLike
  /**
   * Generation of the latest request or write for this key. A settling fetch lands in its entry
   * only while it is still the newest; a newer fetch, `.set()` or hydration for the same key
   * discards it. Unlike the runtime-wide `fetchId`, another key's request never discards it.
   */
  fetchSeq: number
  /** Real query promise staged by selector `.suspend()` before the resource is observable. */
  suspendPromise?: Promise<unknown>
  /** Rejection retained for an ErrorBoundary on the next render retry. */
  suspendError?: Error
  /** Whether the staged result still needs to become the active proxy after commit. */
  suspendNeedsCommit?: boolean
  /**
   * Whether this key's `.suspend()` owner loads it behind the previous result
   * (`placeholderData`). Decided against the key active before it when the owner activates in
   * the layout phase; consumed by `commitSuspend`.
   */
  loadBehindPlaceholder?: boolean
  /** Whether the latest result came from a render-time `.suspend()` request in this registry. */
  suspendFetched?: boolean
  /** Whether resolved hydration still needs lifecycle persistence after commit. */
  hydrationNeedsCommit?: boolean
  /** Whether lifecycle adapters have already attempted restoration for this key. */
  resourceHydrated?: boolean
}

export type SuspenseState = {
  promise: Promise<unknown> | null
  error: Error | null
}

export type QueryBindingRegistry = {
  boundResourceValue: WeakMap<object, Record<string, unknown>>
  boundPathProxy: WeakMap<object, Map<string, object>>
  boundResourceRuntime: WeakMap<object, ResourceRuntimeState>
  /** In-flight selector requests keyed per bound resource and serialized argument. */
  selectorLoads: WeakMap<object, Map<QueryCacheKey, Promise<unknown>>>
  suspense: Map<string, SuspenseState>
  /**
   * Tracks every runtime created in this registry, indexed by the owning
   * model's key. Used by the GC scheduler to enumerate which cache entries
   * belong to a model when its observer count transitions to 0.
   */
  runtimesByModel: Map<symbol, Set<ResourceRuntimeState>>
  /** Models whose last React observer has left. Imperative-only runtimes own their clocks. */
  unobservedModels: Set<symbol>
  /** Provider defaults passed opaquely to resource lifecycle adapters. */
  providerDefaults?: Record<string, unknown>
  /** Provider-scoped services shared by lifecycle adapters. */
  services: Map<symbol, unknown>
  /** Lazily resolves another model from the same provider. */
  getModelState?: (model: object) => object
  /**
   * Another model's current snapshot, or `undefined` while the provider has not created it.
   * Never creates, observes or marks the model as read; `seed` reads other models through it.
   */
  peekModelSnapshot?: (model: object) => object | undefined
  /** Provider transport carrying server-resolved `.suspend()` results into the browser cache. */
  suspendStream?: SuspendStream
}

/** Hears every committed activation of a query runtime; `undefined` when gc reset the active key. */
export type QueryActivationListener = (key: QueryCacheKey | undefined) => void

/**
 * One component's pinned key for a query runtime. Argument-less reads in that component resolve
 * through the pin instead of the runtime-wide `activeKey`, so a page kept alive in a hidden
 * `<Activity>` keeps rendering its own item.
 */
export type QueryFollowerPin = {
  key: QueryCacheKey | undefined
  /** Whether a committed activation (or the passive fallback) has settled this pin. */
  confirmed: boolean
}

export type QueryFollowerPins = Map<ResourceRuntimeState, QueryFollowerPin>

export type QueryActivateOptions = {
  /** Clear `stagedKey` and notify listeners. Render-time activations leave both for the commit. */
  commit?: boolean
  /** Call-level placeholder override used when mirroring an unqueried entry. */
  placeholderData?: PlaceholderData<unknown, unknown>
}

export type ResourceRuntimeState = {
  path: string
  lastArg?: unknown
  /** Key mirrored in the model field. Written only by the accessor's `activate()`. */
  activeKey?: QueryCacheKey
  /**
   * Key an owner (`load(key)` / `suspend(key)` in a selector) rendered with before its commit.
   * Render-only: followers rendered after the owner pin it; it never touches the model field.
   */
  stagedKey?: QueryCacheKey
  /** The argument behind `stagedKey`, for followers reading a key whose entry does not exist yet. */
  stagedArg?: unknown
  /** Followers currently subscribed from their layout effect. */
  listeners: Set<QueryActivationListener>
  /**
   * Weak references to the pin maps of components that read this runtime as a follower. A key
   * that any live holder still pins is retained from gc, so a hidden page keeps its entry.
   */
  pinHolders: Set<WeakRef<QueryFollowerPins>>
  /** The accessor's `activate()`; lets the gc scheduler reset the active key through it. */
  activate?: (key: QueryCacheKey | undefined, arg: unknown, options?: QueryActivateOptions) => void
  fetchId: number
  slowLoading?: import('./slow-loading').SlowLoadingClock
  cacheEntries: Map<QueryCacheKey, QueryCacheEntry>
  subscriptionCleanup?: () => void
  refetchIntervalId?: ReturnType<typeof setInterval>
  streamAbortController?: AbortController
  /**
   * Configured gcTime for this runtime, resolved at bind time from
   * descriptor options + provider defaults. Used when scheduling eviction
   * after the owning model loses its last observer.
   */
  gcTime: number
  /**
   * Pending eviction timers keyed by cache entry key. Populated when the
   * owning model's observer count drops to 0 and cleared when it rises
   * back to >=1.
   */
  gcTimers: Map<QueryCacheKey, ReturnType<typeof setTimeout>>
}

export type ResourceHydratedView = {
  data: unknown
  state: Record<string, unknown>
  fetchedAt: number
  cursorHistory?: Array<string | null>
  lastResult?: unknown
}

export type ResourceLifecycleBindContext = {
  state: ResourceDataLike
  descriptor: AnyResourceDescriptor
  path: string
  runtime: ResourceRuntimeState
  registry: QueryBindingRegistry
}

export type ResourceLifecycleSuccessContext = {
  entry: QueryCacheEntry
  fetchedAt: number
  requestToken: unknown
}

export type ResourceLifecycleApplyContext = {
  /** Resource state immediately before this remote result or stream chunk was applied. */
  previousState: Readonly<ResourceDataLike>
  /** The raw value returned by the query driver. */
  result: unknown
  /** Whether an infinite query appended this result to the current data. */
  appendData: boolean
  requestToken: unknown
}

export type ResourceLifecycleBinding = {
  activate?(key: QueryCacheKey, arg: unknown): void
  hydrate?(): Promise<ResourceHydratedView | undefined>
  beginRequest?(): unknown
  /** Reconcile an applied remote value synchronously before observers flush. */
  afterApply?(context: ResourceLifecycleApplyContext): void
  afterSuccess?(context: ResourceLifecycleSuccessContext): Promise<void> | void
  runInternal?<T>(callback: () => T): T
  preserveSuccessOnError?: boolean
  decorateController?(controller: ResourceDataLike): ResourceDataLike
}

export type ResourceLifecycleFactory = {
  bind(context: ResourceLifecycleBindContext): ResourceLifecycleBinding | undefined
}

export type ResourceTypeOverride<TBound, TSelectable> = {
  [RESOURCE_TYPE_OVERRIDE]: {
    bound: TBound
    selectable: TSelectable
  }
}
