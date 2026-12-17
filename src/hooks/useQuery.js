import { useCallback, useEffect, useRef, useState } from 'react';

export function useQuery(fn, deps = []) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);
  const fnRef = useRef(fn);

  useEffect(() => {
    fnRef.current = fn;
  });

  const refetch = useCallback(() => {
    setReloadToken((t) => t + 1);
  }, []);

  const depsKey = JSON.stringify(deps);

  useEffect(() => {
    let active = true;
    Promise.resolve()
      .then(() => {
        if (!active) return null;
        setLoading(true);
        setError('');
        return fnRef.current();
      })
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'An unexpected error occurred.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [depsKey, reloadToken]);

  return { data, error, loading, refetch };
}
