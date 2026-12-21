import { ModalContext } from 'components/app/providers/ModalProvider';
import { useContext } from 'react';

const useMyModal = () => {
  const context = useContext(ModalContext);
  if (!context) throw new Error('useMyModal must be used within ModalProvider');
  return context;
};

export default useMyModal;
