require('should');

const App = require('../../index');

describe('Create - create_scaffolding_completely_concrete_tangible_thing', () => {
  it('should create an object', async () => {
    const previousBaseUrl = process.env.BASE_URL;
    process.env.BASE_URL = 'https://example.test';
    const expected = { id: 9, text_field_value: 'sample' };
    let request;
    const bundle = {
      authData: {
        access_token: 'test-token',
      },
      inputData: {
        absolutely_abstract_creative_concept_id: 8,
        text_field_value: 'sample',
      },
    };
    const z = {
      request: async (options) => {
        request = options;
        return { throwForStatus() {}, json: expected };
      },
    };

    try {
      const result = await App.creates[
        'create_scaffolding_completely_concrete_tangible_thing'
      ].operation.perform(z, bundle);
      result.should.eql(expected);
      request.url.should.equal(
        'https://example.test/api/v1/scaffolding/absolutely_abstract/creative_concepts/8/completely_concrete/tangible_things'
      );
      request.headers.Authorization.should.equal('Bearer test-token');
    } finally {
      if (previousBaseUrl === undefined) delete process.env.BASE_URL;
      else process.env.BASE_URL = previousBaseUrl;
    }
  });
});
