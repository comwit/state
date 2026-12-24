// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'
import { ComwitProvider, create, model, query } from '../src'

type Board = { filter: { tags: string[] }; rows: { id: string }[] }

const emptyBoard = (): Board => ({ filter: { tags: [] }, rows: [{ id: 'initial' }] })

/** `a` has a seed, any other key starts from the query's nested `initialData`. */
function setup() {
  const initialData = emptyBoard()
  const boards = model({
    board: query<Board, string, Board>({
      initialData,
      queryFn: () => new Promise<Board>(() => {}),
      seed: (id) => (id === 'a' ? { filter: { tags: ['seed'] }, rows: [{ id: 'a' }] } : null),
    }),
  })
  const useBoards = create(boards, { actions: [] })
  function Reader({ id }: { id: string }) {
    const board = useBoards((state) => state.board.load(id))
    return <div data-testid="board">{JSON.stringify(board.data)}</div>
  }
  return { initialData, Reader }
}

async function renderAsync(ui: React.ReactElement) {
  let result!: ReturnType<typeof render>
  await act(async () => {
    result = render(ui)
  })
  return result
}

const shown = () => JSON.parse(screen.getByTestId('board').textContent!) as Board

afterEach(cleanup)

describe('painting a seed leaves the shared initialData alone', () => {
  test('a second provider starts from clean initial data', async () => {
    const { initialData, Reader } = setup()
    const first = await renderAsync(
      <ComwitProvider>
        <Reader id="a" />
      </ComwitProvider>
    )
    expect(shown().filter.tags).toEqual(['seed'])
    first.unmount()

    await renderAsync(
      <ComwitProvider>
        <Reader id="b" />
      </ComwitProvider>
    )
    expect(shown()).toEqual(emptyBoard())
    // Nested values must stay plain: a state proxy here cannot be cloned.
    expect(structuredClone(initialData)).toEqual(emptyBoard())
  })

  test('the same provider can move from a seeded key to a key without a seed', async () => {
    const { Reader } = setup()
    const { rerender } = await renderAsync(
      <ComwitProvider>
        <Reader id="a" />
      </ComwitProvider>
    )
    expect(shown().filter.tags).toEqual(['seed'])

    await act(async () => {
      rerender(
        <ComwitProvider>
          <Reader id="b" />
        </ComwitProvider>
      )
    })
    expect(shown()).toEqual(emptyBoard())
  })
})
