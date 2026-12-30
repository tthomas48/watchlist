import { Box } from '@mui/material';

export default function TabPanel({
  children,
  value,
  index,
  idBase,
  keepMounted = false,
  sx,
  ...other
}) {
  const active = value === index;

  return (
    <Box
      role="tabpanel"
      hidden={!active}
      id={`${idBase}-tabpanel-${index}`}
      aria-labelledby={`${idBase}-tab-${index}`}
      sx={active ? sx : { ...sx, display: 'none' }}
      {...other}
    >
      {(keepMounted || active) ? children : null}
    </Box>
  );
}
