import { readResourceSeed, serializeResourceArg } from './accessor'
import type {
  AnyResourceDescriptor,
  PlaceholderData,
  QueryBindingRegistry,
  QueryCacheKey,
  QueryFollowerPin,
  QueryFollowerPins,
  ResourceDataLike,
  ResourceDescriptorMap,
  ResourceRuntimeState,
} from './types'
import {
  keepPreviousKey,
  RESOURCE_ACTIVATE,
  RESOURCE_LOAD_ONLY,
  RESOURCE_SUSPEND_COMMIT,
  RESOURCE_SUSPEND_PLACEHOLDER,
  RESOURCE_SUSPEND_PREPARE,
  RESOURCE_SUSPEND_RESTORE,
  RESOURCE_SUSPEND_STREAM,
  type LoadOnlyResource,
} from './types'
import type { StreamedSuspendResult } from './stream'
import { SETTLED, suspendOn } from './suspense'

export type QuerySelectorLoad = {
  arg: unknown
  controller: ResourceDataLike
  hasArg: boolean
  key: QueryCacheKey
  path: string
  method: string
  mode: 'load' | 'suspend'
  /**
   * Whether this call chooses the key: `load(key)` / `suspend(key)` with an argument, or an
   * argument-less call while the runtime has no active key yet. An argument-less `load()` with a
   * current key only follows it.
   */
  owner: boolean
  /**
   * Set by the owner's layout effect when it re-runs with an unchanged key (a kept-alive page
   * shown again, StrictMode): the key this component's pin witnessed last, where a confirm from
   * elsewhere (an action, a child owner) moved the page while it was visible. Activation, the
   * suspend commit and the fetch act on it; `key` stays the render key for `owned` and the
   * effect deps.
   */
  resume?: { key: QueryCacheKey; arg: unknown }
  /** A streamed `.suspend()` result initialized this never-read model during the selector. */
  initialized?: boolean
  /** The selector painted this key's seed; it upgrades after commit instead of suspending. */
  seeded?: boolean
}

/**
 * What `cachedState` resolves: an owner's selector load, or a follower's view of its pinned key
 * (`mode: 'follow'`), which reads like a `.suspend()` key but is never collected as a load.
 */
type QuerySelectorView = Pick<QuerySelectorLoad, 'key' | 'arg' | 'seeded'> & {
  mode: QuerySelectorLoad['mode'] | 'follow'
}

type SuspendKeys = Map<ResourceRuntimeState, (QueryCacheKey | undefined)[]>

/**
 * One `useModel()` instance's view of the query runtimes it reads. Argument-less reads resolve
 * through `pins` instead of the runtime-wide `activeKey`; owners record the key they confirmed.
 */
export type QueryFollowContext = {
  /** Each hook tracks .suspend() calls in order per runtime, independent of follower pins. */
  committedSuspends?: SuspendKeys
  renderedSuspends?: SuspendKeys
  retained?: { runtime: ResourceRuntimeState; pending?: Promise<unknown> }[]
  /** Pinned key per runtime for this component's argument-less reads. */
  pins: QueryFollowerPins
  /** Weak handle registered on runtimes so pinned entries survive gc while the component lives. */
  holder: WeakRef<QueryFollowerPins>
  /** Key each owner call in this component last confirmed, per runtime. */
  owned: Map<ResourceRuntimeState, QueryCacheKey>
  /** Runtimes read as a follower during the latest selector run. */
  followed: Set<ResourceRuntimeState>
  /** True while a selector runs: only then do argument-less reads create pins. */
  collecting: boolean
}

export function createQueryFollowContext(): QueryFollowContext {
  const pins: QueryFollowerPins = new Map()
  const holder =
    typeof WeakRef === 'function'
      ? new WeakRef(pins)
      : ({ deref: () => pins } as unknown as WeakRef<QueryFollowerPins>)
  return { pins, holder, owned: new Map(), followed: new Set(), collecting: false }
}

/**
 * This component's pin for a runtime. A first pin takes the key an owner above has just staged
 * in this render, else the active key, so the first render already shows the owner's item; it
 * is confirmed from the owner's commit or the passive fallback.
 */
function followerPin(
  follow: QueryFollowContext,
  runtime: ResourceRuntimeState
): QueryFollowerPin | undefined {
  let pin = follow.pins.get(runtime)
  if (!pin) {
    if (!follow.collecting) return undefined
    pin = { key: runtime.stagedKey ?? runtime.activeKey, confirmed: false }
    follow.pins.set(runtime, pin)
    runtime.pinHolders.add(follow.holder)
  }
  if (follow.collecting) follow.followed.add(runtime)
  return pin
}

/**
 * The argument behind a key a follower reads: from its entry, else from the owner that staged
 * it in this render (its entry exists only once that owner activates in the layout phase).
 */
function keyArg(runtime: ResourceRuntimeState, key: QueryCacheKey): unknown {
  const entry = runtime.cacheEntries.get(key)
  if (entry) return entry.arg
  return runtime.stagedKey === key ? runtime.stagedArg : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasNestedPath(pathMap: ResourceDescriptorMap, basePath: string) {
  const dotPrefix = `${basePath}.`
  const bracketPrefix = `${basePath}[`

  for (const key of pathMap.keys()) {
    if (key === basePath) return true
    if (key.startsWith(dotPrefix)) return true
    if (key.startsWith(bracketPrefix)) return true
  }

  return false
}

function selectorLoadsFor(
  registry: QueryBindingRegistry,
  controller: object
): Map<QueryCacheKey, Promise<unknown>> | undefined {
  return registry.selectorLoads.get(controller)
}

function pendingState(descriptor: AnyResourceDescriptor, isFetching: boolean) {
  return Object.freeze({
    ...descriptor.initialState,
    isLoading: true,
    isFetching,
    isError: false,
    error: null,
  }) as ResourceDataLike
}

/** Previous data shown while a `.suspend()` key with `placeholderData` loads after commit. */
function placeholderState(
  state: ResourceDataLike,
  controller: ResourceDataLike,
  key: QueryCacheKey,
  arg: unknown
): ResourceDataLike | undefined {
  const read = Reflect.get(controller, RESOURCE_SUSPEND_PLACEHOLDER)
  if (typeof read !== 'function') return
  const placeholder = read.call(controller, key) as
    | { placeholderData: PlaceholderData<unknown, unknown> }
    | undefined
  if (!placeholder) return
  const { placeholderData } = placeholder
  return Object.freeze({
    ...state,
    data:
      typeof placeholderData === 'function'
        ? (placeholderData as (queryArg: unknown, previousData: unknown) => unknown)(
            arg,
            state.data
          )
        : placeholderData,
    isLoading: false,
    isFetching: true,
    isError: false,
    error: null,
  }) as ResourceDataLike
}

/**
 * The key's seed shown before its upgrade starts after commit. Mirrors `placeholderState`:
 * `isFetching` is already true because the upgrade is certain to follow this commit.
 */
function seededState(descriptor: AnyResourceDescriptor, seed: unknown): ResourceDataLike {
  return Object.freeze({
    ...descriptor.initialState,
    data: seed,
    isPartial: true,
    isLoading: false,
    isFetching: true,
    isSuccess: false,
    isError: false,
    error: null,
  }) as ResourceDataLike
}

function cachedState(
  state: ResourceDataLike,
  root: object,
  runtime: ResourceRuntimeState | undefined,
  controller: ResourceDataLike,
  descriptor: AnyResourceDescriptor,
  registry: QueryBindingRegistry,
  load: QuerySelectorView
): ResourceDataLike {
  const { key, arg, mode } = load
  const activeEntry = runtime?.activeKey === key ? runtime.cacheEntries.get(key) : undefined
  // A first `.suspend()` result is already the proxy value, but until the selecting tree commits
  // the caller keeps reading its immutable staged snapshot, exactly as before activation.
  if (activeEntry && !activeEntry.suspendNeedsCommit) {
    // The proxy shows this key's seed (upgrading, or its upgrade failed): keep it painted.
    if (state.isPartial === true) load.seeded = true
    return state
  }

  const entry = runtime?.cacheEntries.get(key)
  const pending =
    entry?.suspendPromise !== undefined ||
    (selectorLoadsFor(registry, controller)?.has(key) ?? false)

  if (entry?.hasQueried) {
    return Object.freeze({
      ...entry.state,
      isLoading: false,
      isFetching: pending,
    }) as ResourceDataLike
  }

  // A render-time `.suspend()` rejection is staged on the entry together with `suspendError`.
  // Any other never-succeeded entry still holds the proxy snapshot taken when it was created,
  // which may be another key's state (e.g. a failed seeded upgrade) and must not be shown here.
  const entryState = entry?.state
  if (entryState?.isError === true && entry?.suspendError !== undefined) {
    return entryState
  }

  // The key's own partial value beats another key's placeholder. It is read from the model
  // snapshot this selector renders from, so the seed cannot write to the store during render;
  // `read(other)` peeks other models' snapshots the same way, without creating or observing them.
  const seed = readResourceSeed(descriptor, arg, root, registry)
  if (seed !== undefined) {
    load.seeded = true
    return seededState(descriptor, seed)
  }

  // A `.suspend()` key, or a follower pinned to one, keeps the previous result through
  // `placeholderData` until the key loads after commit.
  if (mode !== 'load') {
    const placeholder = placeholderState(state, controller, key, arg)
    if (placeholder) return placeholder
  }

  return pendingState(descriptor, pending)
}

function createResourceSelector(
  state: ResourceDataLike,
  root: object,
  controller: ResourceDataLike,
  descriptor: AnyResourceDescriptor,
  path: string,
  registry: QueryBindingRegistry,
  loads: QuerySelectorLoad[],
  hookId: string | undefined,
  mayInitialize: boolean,
  follow: QueryFollowContext | undefined
) {
  const runtime = registry.boundResourceRuntime.get(controller)
  // Pin at field access: a selector may return the field itself and the component reads `.data`
  // from it after the selector ran, so the pin and the follower subscription must exist by then.
  if (runtime && follow) followerPin(follow, runtime)

  /**
   * What an argument-less read sees: the live model field while this component's pin is the
   * active, committed key; otherwise its pinned entry through `cachedState`'s branches.
   */
  const followerView = (): ResourceDataLike => {
    if (!runtime || !follow) return state
    const key = followerPin(follow, runtime)?.key
    if (key === undefined) return state
    return cachedState(state, root, runtime, controller, descriptor, registry, {
      key,
      arg: keyArg(runtime, key),
      mode: 'follow',
    })
  }

  return new Proxy(state, {
    get(target, prop) {
      if (
        prop === 'suspend' &&
        (descriptor as Partial<LoadOnlyResource>)[RESOURCE_LOAD_ONLY] === true
      ) {
        return () => {
          throw new Error(
            `[comwit] .suspend() is not available on "${path}": local resources are read with ` +
              '.load() (local.query(), local.infinite()) or .restore() (local())'
          )
        }
      }
      const selectorMethod = descriptor.selectorMethod ?? 'load'
      const isSuspend =
        prop === 'suspend' && selectorMethod === 'load' && descriptor.kind !== 'realtime'
      if (prop !== selectorMethod && !isSuspend) return Reflect.get(followerView(), prop)

      return (...args: unknown[]) => {
        const hasArg = args.length > 0
        let arg = hasArg ? args[0] : undefined
        // Resolve the sentinel before serialization, staging or request preparation. A pin
        // can move to another reader's key, and an abandoned render can stage a different key.
        const retain = isSuspend && arg === keepPreviousKey
        let key = retain ? undefined : serializeResourceArg(descriptor, arg)
        if (isSuspend && runtime && follow?.collecting) {
          const reads = (follow.renderedSuspends ??= new Map())
          const keys = reads.get(runtime) ?? []
          if (retain) {
            key = follow.committedSuspends?.get(runtime)?.[keys.length]
            const pending =
              key === undefined ? undefined : selectorLoadsFor(registry, controller)?.get(key)
            const retained = (follow.retained ??= [])
            retained.push({ runtime, pending })
          }
          keys.push(key)
          reads.set(runtime, keys)
        }
        if (retain || key === undefined) {
          // Never derive a placeholder from another reader's active value.
          const entry = key === undefined ? undefined : runtime?.cacheEntries.get(key)
          if (entry && runtime?.activeKey === key) return state
          if (entry?.hasQueried || entry?.state.isPartial === true) return entry.state
          return Object.freeze({ ...descriptor.initialState })
        }
        let owner = true

        if (!hasArg && !isSuspend && runtime && follow) {
          // `load()` without an argument loads the current key and never chooses one. It owns the
          // `undefined` key only while nothing is active and nothing else is staged (its own stage
          // of that key included, so the selector's repeated runs agree). Otherwise it follows:
          // this component's pin, else the key an owner staged in this render, else the active
          // key. A stale `stagedKey` left by a tree that never committed is cleared by the first
          // follower that pins it (the passive fallback in useModel), which then takes ownership.
          const owns =
            runtime.activeKey === undefined &&
            (runtime.stagedKey === undefined || runtime.stagedKey === key)
          const current = owns
            ? undefined
            : (followerPin(follow, runtime)?.key ?? runtime.stagedKey ?? runtime.activeKey)
          if (current !== undefined) {
            key = current
            arg = keyArg(runtime, current)
            owner = false
          }
        }

        if (owner && runtime && follow) {
          // Stage on mount and whenever the key differs from the one this owner last confirmed.
          // A hidden page re-rendering with an unchanged key leaves `stagedKey` alone, and so
          // its own pin: that pin may hold a key a confirm from elsewhere (an action, a child
          // owner) moved the page to while it was visible, which its layout effect resumes.
          const pin = followerPin(follow, runtime)
          if (follow.owned.get(runtime) !== key) {
            runtime.stagedKey = key
            runtime.stagedArg = arg
            if (pin && pin.key !== key) {
              pin.key = key
              pin.confirmed = false
            }
          }
        }

        const load: QuerySelectorLoad = {
          arg,
          controller,
          hasArg,
          key,
          path,
          method: isSuspend ? 'suspend' : selectorMethod,
          mode: isSuspend ? 'suspend' : 'load',
          owner,
        }
        loads.push(load)

        // A result the server already resolved must seed the key before this snapshot is read,
        // so the hydrating render matches the server HTML without throwing or refetching.
        if (isSuspend && hookId !== undefined && registry.suspendStream) {
          const restore = Reflect.get(controller, RESOURCE_SUSPEND_RESTORE)
          if (
            typeof restore === 'function' &&
            restore.call(controller, arg, hasArg, key, hookId, mayInitialize) === true
          ) {
            load.initialized = true
          }
        }

        return cachedState(state, root, runtime, controller, descriptor, registry, load)
      }
    },
  })
}

function bindSelectorPath(
  state: object,
  root: object,
  controller: object,
  descriptors: ResourceDescriptorMap,
  registry: QueryBindingRegistry,
  loads: QuerySelectorLoad[],
  hookId: string | undefined,
  mayInitialize: boolean,
  follow: QueryFollowContext | undefined,
  path = ''
): object {
  return new Proxy(state, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver)

      const key = String(prop)
      const nextPath = path ? (Array.isArray(target) ? `${path}[${key}]` : `${path}.${key}`) : key
      const next = Reflect.get(target, prop, receiver)
      const descriptor = descriptors.get(nextPath)

      if (descriptor && isRecord(next)) {
        const bound = Reflect.get(controller, prop, controller)
        if (!isRecord(bound)) return next
        return createResourceSelector(
          next,
          root,
          bound,
          descriptor,
          nextPath,
          registry,
          loads,
          hookId,
          mayInitialize,
          follow
        )
      }

      if (isRecord(next) && hasNestedPath(descriptors, nextPath)) {
        const bound = Reflect.get(controller, prop, controller)
        if (!isRecord(bound)) return next
        return bindSelectorPath(
          next,
          root,
          bound,
          descriptors,
          registry,
          loads,
          hookId,
          mayInitialize,
          follow,
          nextPath
        )
      }

      return next
    },
  })
}

export function createQuerySelectorState<T extends object>(
  state: T,
  controller: object,
  descriptors: ResourceDescriptorMap,
  registry: QueryBindingRegistry,
  loads: QuerySelectorLoad[],
  hookId?: string,
  mayInitialize = false,
  follow?: QueryFollowContext
): T {
  if (descriptors.size === 0) return state
  const target = Object.isFrozen(state) ? { ...state } : state
  // Descriptor `seed` functions read the model through this read-only snapshot.
  return bindSelectorPath(
    target,
    state,
    controller,
    descriptors,
    registry,
    loads,
    hookId,
    mayInitialize,
    follow
  ) as T
}

/**
 * Queue every `.suspend()` key this selector resolved through a render-time request so the
 * provider can stream it before the HTML that used it. Only meaningful on the server; the
 * browser transport ignores records.
 */
export function recordQuerySelectorSuspense(
  loads: QuerySelectorLoad[],
  registry: QueryBindingRegistry,
  hookId: string
): void {
  const stream = registry.suspendStream
  if (!stream) return

  for (const load of loads) {
    if (load.mode !== 'suspend') continue
    const read = Reflect.get(load.controller, RESOURCE_SUSPEND_STREAM)
    if (typeof read !== 'function') continue
    const resolved = read.call(load.controller, load.key) as StreamedSuspendResult | undefined
    if (!resolved) continue
    stream.record({
      id: hookId,
      path: load.path,
      key: load.key,
      fetchedAt: resolved.fetchedAt,
      result: resolved.result,
    })
  }
}

export function querySelectorLoadKey(loads: QuerySelectorLoad[]): string {
  return JSON.stringify(loads.map(({ path, key, mode }) => [path, key, mode]))
}

/**
 * Starts every `.suspend()` request collected by the current selector after
 * useSyncExternalStore has finished reading its snapshot. The accessor only
 * mutates its non-observable key cache during this phase.
 *
 * Every distinct suspend key yields one thenable, in selector order, whether it is still
 * pending or already settled: `suspendOn` hands the whole list to React 19 `use()`, whose
 * per-render slots must line up across replays. A failed request throws instead.
 */
export function prepareQuerySelectorSuspense(
  loads: QuerySelectorLoad[],
  registry: QueryBindingRegistry
): void {
  const suspendLoads = loads.filter((load) => load.mode === 'suspend')
  if (suspendLoads.length === 0) return

  const seen = new WeakMap<object, Set<QueryCacheKey>>()
  const thenables: Promise<unknown>[] = []
  let firstError: unknown

  for (const load of suspendLoads) {
    let controllerKeys = seen.get(load.controller)
    if (!controllerKeys) {
      controllerKeys = new Set()
      seen.set(load.controller, controllerKeys)
    }
    if (controllerKeys.has(load.key)) continue
    controllerKeys.add(load.key)

    const prepare = Reflect.get(load.controller, RESOURCE_SUSPEND_PREPARE)
    if (typeof prepare !== 'function') continue

    try {
      const promise = prepare.call(
        load.controller,
        load.arg,
        load.hasArg,
        load.key,
        load.controller,
        load.seeded === true
      )
      thenables.push(promise instanceof Promise ? promise : SETTLED)
    } catch (error) {
      firstError ??= error
    }
  }

  if (firstError !== undefined) throw firstError
  suspendOn(thenables)
}

/** The key and argument an owner load acts on: its render key, or the key it resumes. */
function ownerTarget(load: QuerySelectorLoad): { key: QueryCacheKey; arg: unknown } {
  return load.resume ?? { key: load.key, arg: load.arg }
}

/**
 * Confirm every owner collected by the selector in the layout phase: `activate(key)` moves the
 * model field to the owner's key and settles followers before paint, whatever the `enabled` /
 * `dependsOn` gates or the in-flight dedupe decide about the fetch itself. A `suspend(key)` owner
 * also records here whether its key loads behind the previous result (`placeholderData`), a
 * decision read against the key that was active before it.
 */
export function activateQuerySelectorOwners(loads: QuerySelectorLoad[]): void {
  const seen = new Set<string>()
  for (const load of loads) {
    if (!load.owner) continue
    const target = ownerTarget(load)
    const identity = `${load.path}\u0000${target.key}`
    if (seen.has(identity)) continue
    seen.add(identity)
    const activate = Reflect.get(load.controller, RESOURCE_ACTIVATE)
    if (typeof activate !== 'function') continue
    activate.call(load.controller, target.arg, target.key, load.mode)
  }
}

export function runQuerySelectorLoads(
  loads: QuerySelectorLoad[],
  registry: QueryBindingRegistry
): void {
  runSelectedQueryLoads(
    loads.filter((load) => load.mode === 'load'),
    registry,
    false
  )
}

/** Commit render-staged `.suspend()` entries after React commits the tree. */
export function commitQuerySelectorSuspenseLoads(
  loads: QuerySelectorLoad[],
  registry: QueryBindingRegistry
): void {
  runSelectedQueryLoads(
    loads.filter((load) => load.mode === 'suspend'),
    registry,
    true
  )
}

function runSelectedQueryLoads(
  loads: QuerySelectorLoad[],
  registry: QueryBindingRegistry,
  commitSuspense: boolean
): void {
  const selected = new Map<string, { load: QuerySelectorLoad; key: QueryCacheKey; arg: unknown }>()

  for (const load of loads) {
    const target = load.owner ? ownerTarget(load) : { key: load.key, arg: load.arg }
    const identity = `${load.path}\u0000${target.key}`
    const previous = selected.get(identity)
    if (!previous || load.mode === 'suspend') selected.set(identity, { load, ...target })
  }

  for (let { load, key, arg } of selected.values()) {
    // A follower only refreshes the key the model field is on; it never moves `activeKey`. Its
    // render-time key may also be stale (an owner rendered after it), in which case the confirm
    // re-render collects a fresh load. It fetches with the entry's own argument: the owner that
    // activated the key recorded it there.
    if (!load.owner) {
      const runtime = registry.boundResourceRuntime.get(load.controller)
      if (runtime) {
        if (runtime.activeKey !== key) continue
        const entry = runtime.cacheEntries.get(key)
        if (!entry) continue
        arg = entry.arg
      }
    }
    let pending = registry.selectorLoads.get(load.controller)
    if (!pending) {
      pending = new Map()
      registry.selectorLoads.set(load.controller, pending)
    }
    if (pending.has(key)) continue

    const controllerMethod = commitSuspense
      ? Reflect.get(load.controller, RESOURCE_SUSPEND_COMMIT)
      : load.controller[load.method === 'load' ? 'query' : load.method]
    if (typeof controllerMethod !== 'function') continue

    // A resumed key is always explicit; the seed decision was taken for the render key only.
    const resumed = load.resume !== undefined
    const hasArg = load.hasArg || resumed
    let promise: Promise<unknown>
    try {
      const result = commitSuspense
        ? controllerMethod.call(
            load.controller,
            arg,
            hasArg,
            key,
            !resumed && load.seeded === true
          )
        : hasArg || !load.owner
          ? controllerMethod.call(load.controller, arg, undefined)
          : controllerMethod.call(load.controller)
      promise = Promise.resolve(result)
    } catch (error) {
      promise = Promise.reject(error)
    }

    pending.set(key, promise)
    promise
      .catch(() => {})
      .finally(() => {
        if (pending?.get(key) === promise) {
          pending.delete(key)
        }
      })
  }
}
