import { render } from '@testing-library/react';
import AnnotationPreview from './AnnotationPreview';

it('accepts inactive preview props without requiring an active selector', () => {
  const { container } = render(
    <AnnotationPreview annotationType={null} anchorEl={null} enrichRequest={null} open={false} />
  );

  expect(container).toBeEmptyDOMElement();
});
