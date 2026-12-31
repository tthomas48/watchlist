import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import Api from '../service/api';

const DEFAULT_APP_NAME = 'Watchlist';

export default function useAppName() {
  const statusQuery = useQuery({
    queryKey: ['auth-status'],
    queryFn: async () => Api.getAuthStatus(),
    retry: false,
    staleTime: 60 * 1000,
  });
  const raw = statusQuery.data?.appName;
  const name = typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_APP_NAME;

  useEffect(() => {
    document.title = name;
  }, [name]);

  return name;
}

export { DEFAULT_APP_NAME };
