import { describe, it, expect } from 'vitest'
import { describeStatusErrors } from './status-errors'

describe('describeStatusErrors', () => {
  it('returns null when Meta sent no errors', () => {
    expect(describeStatusErrors(undefined)).toBeNull()
    expect(describeStatusErrors(null)).toBeNull()
    expect(describeStatusErrors([])).toBeNull()
  })

  it('formats code, title and details', () => {
    expect(
      describeStatusErrors([
        {
          code: 131026,
          title: 'Message undeliverable',
          message: 'Message undeliverable',
          error_data: { details: 'Recipient is not a valid WhatsApp user' },
        },
      ]),
    ).toEqual({
      code: 131026,
      message: '131026 Message undeliverable: Recipient is not a valid WhatsApp user',
    })
  })

  it('skips details that just repeat the title', () => {
    expect(
      describeStatusErrors([
        { code: 131047, title: 'Re-engagement message', error_data: { details: 'Re-engagement message' } },
      ]),
    ).toEqual({ code: 131047, message: '131047 Re-engagement message' })
  })

  it('joins several errors and keeps the first code', () => {
    const r = describeStatusErrors([
      { code: 130472, title: "User's number is part of an experiment" },
      { code: 131000, title: 'Something went wrong' },
    ])
    expect(r?.code).toBe(130472)
    expect(r?.message).toBe(
      "130472 User's number is part of an experiment | 131000 Something went wrong",
    )
  })

  it('falls back to the code alone', () => {
    expect(describeStatusErrors([{ code: 368 }])).toEqual({ code: 368, message: '368' })
  })

  it('caps the stored message length', () => {
    const r = describeStatusErrors([{ code: 1, title: 'x'.repeat(2000) }])
    expect(r?.message.length).toBe(500)
  })

  it('ignores junk entries', () => {
    expect(describeStatusErrors([null as never, {} ])).toBeNull()
  })
})
