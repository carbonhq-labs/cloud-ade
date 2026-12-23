import { useState } from "react"
import { createFileInputController, FileInput } from "@ui-sdk/react/file-input"

type Picker = ReturnType<typeof createFileInputController>

const none: File[] = []

/// What a button calls `.open()` on, and the `FilePicker` beside it takes.
function useFilePicker(): Picker {
  return useState(createFileInputController)[0]
}

/// The system's file dialog, drawing nothing itself. It never keeps a file, so
/// the same one can be picked twice. A file of the wrong type is handed over
/// too, since each caller says in its own words what it takes.
function FilePicker({
  picker,
  onPick,
  ...props
}: {
  picker: Picker
  onPick: (files: File[]) => void
  accept?: string
  multiple?: boolean
  directory?: boolean
  disabled?: boolean
  "data-testid"?: string
}) {
  return (
    <FileInput
      hidden
      controller={picker}
      value={none}
      onValueChange={(files) => onPick(files)}
      onReject={(rejected) => onPick(rejected.map(({ file }) => file))}
      announcement={() => null}
      {...props}
    />
  )
}

export { FilePicker, useFilePicker }
