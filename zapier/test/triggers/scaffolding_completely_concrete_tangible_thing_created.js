require('should');

const App = require('../../index');

describe('Trigger - scaffolding_completely_concrete_tangible_thing_created', () => {
  it('should get an array', async () => {
    const event = { id: 9, text_field_value: 'from webhook' };
    const bundle = {
      cleanedRequest: { data: event },
    };

    const results = await App.triggers[
      'scaffolding_completely_concrete_tangible_thing_created'
    ].operation.perform({}, bundle);
    results.should.eql([event]);
  });
});
