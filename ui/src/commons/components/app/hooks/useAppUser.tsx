import { useContext } from 'react';
import { AppUser, AppUserService } from '../AppUserService';
import { AppUserContext } from '../providers/AppUserProvider';

export default function useAppUser<U extends AppUser>(): AppUserService<U> {
  const context = useContext(AppUserContext);
  if (!context) throw new Error('useAppUser must be used within AppUserProvider');
  return context as AppUserService<U>;
}
