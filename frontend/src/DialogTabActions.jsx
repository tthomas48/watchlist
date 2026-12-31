import { Button, DialogActions } from '@mui/material';

export default function DialogTabActions({
  onClose,
  onSave,
  saveLabel = 'Save',
  closeLabel = 'Close',
  saveDisabled = false,
  savePending = false,
  showSave = true,
  saveType = 'button',
  form,
  extraActions = null,
  closeDisabled = false,
  sx,
}) {
  return (
    <DialogActions sx={{ px: 0, pt: 2, pb: 0, flexWrap: 'wrap', gap: 1, ...sx }}>
      {extraActions}
      {onClose && (
        <Button variant="outlined" onClick={onClose} disabled={closeDisabled}>
          {closeLabel}
        </Button>
      )}
      {showSave && (
        <Button
          variant="contained"
          type={saveType}
          form={form}
          onClick={onSave}
          disabled={saveDisabled || savePending}
        >
          {savePending ? 'Saving…' : saveLabel}
        </Button>
      )}
    </DialogActions>
  );
}
