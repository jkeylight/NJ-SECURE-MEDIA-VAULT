const path = require('path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const CopyWebpackPlugin = require('copy-webpack-plugin');

const sharedConfig = {
  mode: process.env.NODE_ENV || 'development',
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        use: 'ts-loader',
        exclude: /node_modules/
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader', 'postcss-loader']
      },
      {
        test: /\.(png|jpg|jpeg|gif|svg|ico)$/,
        type: 'asset/resource'
      }
    ]
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js', '.jsx'],
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@main': path.resolve(__dirname, 'src/main'),
      '@renderer': path.resolve(__dirname, 'src/renderer'),
      '@shared': path.resolve(__dirname, 'src/shared')
    }
  },
  node: {
    __dirname: false,
    __filename: false
  }
};

const mainConfig = {
  ...sharedConfig,
  target: 'electron-main',
  entry: {
    main: './src/main/index.ts',
  },
  output: {
    path: path.resolve(__dirname, 'dist', 'main'),
    filename: 'index.js',
    clean: true
  }
};

const rendererConfig = {
  ...sharedConfig,
  target: 'electron-renderer',
  entry: {
    renderer: './src/renderer/index.tsx'
  },
  output: {
    path: path.resolve(__dirname, 'dist', 'renderer'),
    filename: 'index.js',
    clean: true
  },
  plugins: [
    new HtmlWebpackPlugin({
      template: './src/renderer/index.html',
      filename: 'index.html',
    }),
    new CopyWebpackPlugin({
      patterns: [
        {
          from: 'resources',
          to: 'resources',
          noErrorOnMissing: true
        }
      ]
    })
  ]
};

module.exports = [mainConfig, rendererConfig];
