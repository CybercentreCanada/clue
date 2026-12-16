const getXSRFCookie = () => {
  if (document.cookie !== undefined) {
    try {
      const cookie = document.cookie.split('; ').find(row => row.startsWith('XSRF-TOKEN'));
      return cookie === undefined ? null : cookie.split('=')[1];
    } catch {
      // Ignore... we will return null
    }
  }
  return null;
};

export default getXSRFCookie;
