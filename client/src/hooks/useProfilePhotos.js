import { useEffect, useState } from 'react';
import { api } from '../services/api';

export function useProfilePhotos(user, enabled) {
  const [photos, setPhotos] = useState(null);
  useEffect(() => {
    if (!enabled || !user?._id || user.profileAngles) return;
    let active = true;
    api.getProfilePhotos().then(result => {
      if (active) setPhotos({ id: user._id, angles: result.profileAngles });
    }).catch(error => console.warn('Could not load profile photos:', error.message));
    return () => { active = false; };
  }, [enabled, user?._id, user?.profileAngles]);
  const angles = user?.profileAngles || (photos && photos.id === user?._id ? photos.angles : null);
  return angles ? { ...user, profileAngles: angles } : user;
}
