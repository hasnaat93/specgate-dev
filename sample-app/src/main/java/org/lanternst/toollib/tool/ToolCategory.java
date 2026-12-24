package org.lanternst.toollib.tool;

/** Power tools are lent for 3 days, hand tools for 7. */
public enum ToolCategory {
    POWER(3),
    HAND(7);

    private final int loanDays;

    ToolCategory(int loanDays) {
        this.loanDays = loanDays;
    }

    public int loanDays() {
        return loanDays;
    }
}
