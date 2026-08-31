module.exports = {
  pipeline: jest.fn().mockResolvedValue(jest.fn().mockResolvedValue([])),
  env: {
    localModelPath: '',
    allowRemoteModels: false,
  },
};
