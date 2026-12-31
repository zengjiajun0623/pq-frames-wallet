// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
/// Test tokens. mode 1: transfer returns true and moves nothing.
contract TestToken {
    event Transfer(address indexed from, address indexed to, uint256 value);
    string public constant symbol = "TEST";
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    uint256 immutable mode;
    constructor(uint256 m) { mode = m; }
    function mint(address to, uint256 v) external { balanceOf[to] += v; emit Transfer(address(0), to, v); }
    function transfer(address to, uint256 v) external returns (bool) {
        if (mode == 1) return true;
        balanceOf[msg.sender] -= v; balanceOf[to] += v;
        emit Transfer(msg.sender, to, v);
        return true;
    }
}
