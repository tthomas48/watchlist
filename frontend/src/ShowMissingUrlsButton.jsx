import ToggleButton from '@mui/material/Button';
import CheckIcon from '@mui/icons-material/Check';

function ShowMissingUrlsButton({ showMissingUrls, setShowMissingUrls }) {
  return (
    <ToggleButton
      value="check"
      selected={showMissingUrls}
      onClick={() => {
        setShowMissingUrls(!showMissingUrls);
      }}
    >
      <CheckIcon /> { showMissingUrls ? 'Hide Missing URLs' : 'Show Missing URLs' }
    </ToggleButton>
  );
}
export default ShowMissingUrlsButton;
