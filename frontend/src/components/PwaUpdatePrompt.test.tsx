import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { UPDATE_EVENT } from '../lib/pwa'
import { PwaUpdatePrompt } from './PwaUpdatePrompt'

describe('Aviso de nueva versión (PWA)', () => {
  it('CP-PWA-01: aparece cuando hay una versión nueva y se puede cerrar', async () => {
    render(<PwaUpdatePrompt />)
    expect(screen.queryByText('Hay una nueva versión de EduResuelve.')).toBeNull()
    act(() => {
      window.dispatchEvent(new CustomEvent(UPDATE_EVENT))
    })
    expect(screen.getByText('Hay una nueva versión de EduResuelve.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cerrar aviso de nueva versión' }))
    expect(screen.queryByText('Hay una nueva versión de EduResuelve.')).toBeNull()
  })
})
